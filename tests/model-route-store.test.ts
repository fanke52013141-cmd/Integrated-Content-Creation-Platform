import { describe, expect, it } from 'vitest'
import { AppDatabase } from '../src/main/database.js'
import { ModelRouteStore } from '../src/main/services/model-route-store.js'
import { readGlobalTextPricing, saveGlobalTextPricing } from '../src/main/services/text-pricing.js'
import { USAGE_LIMIT_SETTING } from '../src/main/repositories/settings-catalog.js'

function textProvider(db: AppDatabase, id: string, models: Array<{ modelId: string; isDefault: boolean; enabled?: boolean }>, options: { enabled?: boolean; withKey?: boolean } = {}) {
  db.saveProvider({
    id, displayName: id, protocol: 'openai-compatible', baseUrl: 'http://127.0.0.1:9999/v1', defaultModel: models[0].modelId,
    enabled: options.enabled ?? true, isRelay: false,
    capabilities: { chat: true, jsonMode: false, streaming: true, vision: false, image: false },
    models: models.map((model) => ({ modelId: model.modelId, displayName: model.modelId, reasoningVariants: [], isDefault: model.isDefault, enabled: model.enabled ?? true }))
  }, options.withKey === false ? undefined : Buffer.from('encrypted-key'))
}

describe('Model_Route_Store (Req 12)', () => {
  it('falls back to the default available text model when nothing is saved', () => {
    const db = new AppDatabase(':memory:')
    try {
      textProvider(db, 'p1', [{ modelId: 'fast', isDefault: false }, { modelId: 'main', isDefault: true }])
      expect(new ModelRouteStore(db).resolve('article.generate', 'text')).toEqual({ providerId: 'p1', model: 'main' })
    } finally { db.close() }
  })

  it('returns the saved stage model while it stays available, and each stage is independent', () => {
    const db = new AppDatabase(':memory:')
    try {
      textProvider(db, 'p1', [{ modelId: 'fast', isDefault: false }, { modelId: 'main', isDefault: true }])
      const routes = new ModelRouteStore(db)
      routes.save('framework.generate', { providerId: 'p1', model: 'fast' })
      expect(routes.resolve('framework.generate', 'text')).toEqual({ providerId: 'p1', model: 'fast' })
      expect(routes.resolve('article.generate', 'text')).toEqual({ providerId: 'p1', model: 'main' })
      expect(routes.saved('framework.generate')).toEqual({ providerId: 'p1', model: 'fast' })
    } finally { db.close() }
  })

  it('ignores a saved model that is disabled or whose provider has no key, and returns null when nothing is usable', () => {
    const db = new AppDatabase(':memory:')
    try {
      const routes = new ModelRouteStore(db)
      expect(routes.resolve('article.generate', 'text')).toBeNull()
      textProvider(db, 'nokey', [{ modelId: 'x', isDefault: true }], { withKey: false })
      expect(routes.resolve('article.generate', 'text')).toBeNull()
      textProvider(db, 'p1', [{ modelId: 'off', isDefault: false, enabled: false }, { modelId: 'main', isDefault: true }])
      routes.save('article.generate', { providerId: 'p1', model: 'off' })
      expect(routes.resolve('article.generate', 'text')).toEqual({ providerId: 'p1', model: 'main' })
      routes.save('article.generate', { providerId: 'nokey', model: 'x' })
      expect(routes.resolve('article.generate', 'text')).toEqual({ providerId: 'p1', model: 'main' })
      routes.clear('article.generate')
      expect(routes.saved('article.generate')).toBeNull()
    } finally { db.close() }
  })

  it('resolves image stages only among image models', () => {
    const db = new AppDatabase(':memory:')
    try {
      textProvider(db, 'p1', [{ modelId: 'main', isDefault: true }])
      const routes = new ModelRouteStore(db)
      expect(routes.resolve('studio-image', 'image')).toBeNull()
      db.saveProvider({
        id: 'img', displayName: 'img', protocol: 'openai-compatible', baseUrl: 'http://127.0.0.1:9999/v1', defaultModel: 'pic',
        enabled: true, isRelay: false,
        capabilities: { chat: false, jsonMode: false, streaming: false, vision: false, image: true },
        models: [{ modelId: 'pic', displayName: 'pic', kind: 'image', reasoningVariants: [], isDefault: true, enabled: true }]
      }, Buffer.from('k'))
      expect(routes.resolve('studio-image', 'image')).toEqual({ providerId: 'img', model: 'pic' })
    } finally { db.close() }
  })
})

describe('text pricing in Settings_Store', () => {
  it('defaults to zero, round-trips, and keeps the other usage-limit fields', () => {
    const db = new AppDatabase(':memory:')
    try {
      expect(readGlobalTextPricing(db.settings)).toEqual({ inputPerMillion: 0, outputPerMillion: 0 })
      db.settings.write(USAGE_LIMIT_SETTING, { ...db.settings.read(USAGE_LIMIT_SETTING), enabled: true, dailyCapCny: 20 })
      saveGlobalTextPricing(db.settings, { inputPerMillion: 2, outputPerMillion: 8 })
      expect(readGlobalTextPricing(db.settings)).toEqual({ inputPerMillion: 2, outputPerMillion: 8 })
      const limits = db.settings.read(USAGE_LIMIT_SETTING)
      expect(limits.enabled).toBe(true)
      expect(limits.dailyCapCny).toBe(20)
      expect(() => saveGlobalTextPricing(db.settings, { inputPerMillion: -1, outputPerMillion: 0 })).toThrow()
      expect(readGlobalTextPricing(db.settings)).toEqual({ inputPerMillion: 2, outputPerMillion: 8 })
    } finally { db.close() }
  })
})
import { describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { AppDatabase } from '../src/main/database.js'
import { MIGRATIONS, currentVersion } from '../src/main/db/migrations.js'
import { SettingsRepository } from '../src/main/repositories/settings-repository.js'
import { CIRCUIT_BREAKER_SETTING, CONCURRENCY_SETTING, PROVIDER_CONCURRENCY_SETTING, USAGE_LIMIT_SETTING, modelRouteSetting } from '../src/main/repositories/settings-catalog.js'

function rawRepository() {
  const db = new DatabaseSync(':memory:')
  MIGRATIONS.find((step) => step.version === 7)!.up(db)
  const warn = vi.fn()
  return { db, repo: new SettingsRepository(db, warn), warn }
}

describe('Settings_Store (Req 5)', () => {
  it('migration v7 creates app_settings and a fresh database reaches v7', () => {
    const dir = mkdtempSync(join(tmpdir(), 'moliu-settings-'))
    try {
      const file = join(dir, 'moliu.db')
      new AppDatabase(file).close()
      const raw = new DatabaseSync(file)
      try {
        expect(currentVersion(raw)).toBeGreaterThanOrEqual(7)
        expect(raw.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='app_settings'").get()).toBeTruthy()
      } finally { raw.close() }
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('returns the default for a missing key and round-trips written values', () => {
    const { db, repo } = rawRepository()
    try {
      expect(repo.read(CONCURRENCY_SETTING)).toEqual({ text: 3, image: 2 })
      repo.write(CONCURRENCY_SETTING, { text: 5, image: 1 })
      expect(repo.read(CONCURRENCY_SETTING)).toEqual({ text: 5, image: 1 })
      repo.remove(CONCURRENCY_SETTING.key)
      expect(repo.read(CONCURRENCY_SETTING)).toEqual({ text: 3, image: 2 })
    } finally { db.close() }
  })

  it('falls back and warns only once when the stored JSON is corrupt', () => {
    const { db, repo, warn } = rawRepository()
    try {
      db.prepare('INSERT INTO app_settings(key,value_json,updated_at) VALUES(?,?,?)').run('circuit-breaker', '{not json', new Date().toISOString())
      expect(repo.read(CIRCUIT_BREAKER_SETTING)).toEqual({ failureThreshold: 5, cooldownMs: 300_000 })
      expect(repo.read(CIRCUIT_BREAKER_SETTING)).toEqual({ failureThreshold: 5, cooldownMs: 300_000 })
      expect(warn).toHaveBeenCalledTimes(1)
    } finally { db.close() }
  })

  it('falls back and warns when a stored value violates the schema', () => {
    const { db, repo, warn } = rawRepository()
    try {
      db.prepare('INSERT INTO app_settings(key,value_json,updated_at) VALUES(?,?,?)').run('concurrency', JSON.stringify({ text: 0, image: 'many' }), new Date().toISOString())
      expect(repo.read(CONCURRENCY_SETTING)).toEqual({ text: 3, image: 2 })
      expect(warn).toHaveBeenCalledTimes(1)
    } finally { db.close() }
  })

  it('rejects an invalid value on write and keeps the previous value', () => {
    const { db, repo } = rawRepository()
    try {
      expect(() => repo.write(CONCURRENCY_SETTING, { text: 0, image: 2 })).toThrow()
      expect(repo.read(CONCURRENCY_SETTING)).toEqual({ text: 3, image: 2 })
    } finally { db.close() }
  })

  it('exposes catalog defaults and per-stage model routes', () => {
    const { db, repo } = rawRepository()
    try {
      expect(repo.read(PROVIDER_CONCURRENCY_SETTING)).toEqual({ text: 6, image: 3 })
      expect(repo.read(USAGE_LIMIT_SETTING).enabled).toBe(false)
      expect(repo.read(modelRouteSetting('article.generate'))).toBeNull()
      repo.write(modelRouteSetting('article.generate'), { providerId: 'p1', model: 'm1' })
      expect(repo.read(modelRouteSetting('article.generate'))).toEqual({ providerId: 'p1', model: 'm1' })
      expect(repo.read(modelRouteSetting('layout.plan'))).toBeNull()
      expect(() => modelRouteSetting('Bad Stage!')).toThrow()
    } finally { db.close() }
  })

  it('supports ad-hoc keys with an explicit schema', () => {
    const { db, repo } = rawRepository()
    try {
      const schema = z.object({ a: z.number() })
      repo.set('free-form', { a: 1 }, schema)
      expect(repo.get('free-form', schema, { a: 0 })).toEqual({ a: 1 })
    } finally { db.close() }
  })

  it('persists settings across reopening the same database file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'moliu-settings-reopen-'))
    try {
      const file = join(dir, 'moliu.db')
      const first = new AppDatabase(file)
      first.settings.write(CONCURRENCY_SETTING, { text: 4, image: 2 })
      first.close()
      const second = new AppDatabase(file)
      try { expect(second.settings.read(CONCURRENCY_SETTING)).toEqual({ text: 4, image: 2 }) } finally { second.close() }
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
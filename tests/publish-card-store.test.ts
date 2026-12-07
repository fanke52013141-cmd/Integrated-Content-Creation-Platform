import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { CardGroup } from '../src/shared/publish-cards.js'
import { PublishCardStore } from '../src/main/services/publish-card-store.js'

function sampleGroup(): CardGroup {
  return {
    id: crypto.randomUUID(),
    title: 'AI 工具实操',
    pages: [
      { id: crypto.randomUUID(), type: 'cover', title: 'AI 总结更可靠', text: '给每条结论标出原文出处' },
      { id: crypto.randomUUID(), type: 'steps', title: '三步操作', text: '提问、核对、引用' }
    ],
    forms: {
      xiaohongshu: { title: '让 AI 标原文出处', body: '实操步骤在图片里', topics: '#AI', digest: '' },
      'wechat-newspic': { title: 'AI 工具实操', body: '', topics: '', digest: '给结论保留出处。' }
    },
    deliveries: [],
    updatedAt: ''
  }
}

describe('PublishCardStore', () => {
  it('saves independently, rejects stale saves, and snapshots delivery pages', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'moliu-cards-'))
    try {
      const store = new PublishCardStore(directory)
      const initial = await store.save(sampleGroup())
      expect((await store.list()).map(group => group.id)).toEqual([initial.id])

      await expect(store.save({ ...initial, title: '过期保存', updatedAt: '' })).rejects.toThrow('已在其他窗口更新')
      const delivery = {
        id: crypto.randomUUID(), platform: 'xiaohongshu' as const, status: 'exported' as const,
        createdAt: new Date().toISOString(), title: initial.forms.xiaohongshu.title,
        form: initial.forms.xiaohongshu, pageIds: initial.pages.map(page => page.id),
        groupUpdatedAt: initial.updatedAt
      }
      const delivered = await store.recordDelivery(initial.id, initial.updatedAt, delivery)
      expect(delivered.deliveries[0].pages).toEqual(initial.pages)
      const published = await store.resolveDelivery(initial.id, delivery.id, 'published', 'https://www.xiaohongshu.com/explore/123')
      expect(published.deliveries[0]).toMatchObject({ status: 'published', url: 'https://www.xiaohongshu.com/explore/123' })
      await store.save({
        ...published, pages: published.pages.slice(1), deliveries: [],
        forms: { ...published.forms, xiaohongshu: { ...published.forms.xiaohongshu, pageIds: [] } }
      })
      const refreshed = await store.read(initial.id)
      expect(refreshed?.deliveries[0].pages).toEqual(initial.pages)
      expect(refreshed?.forms.xiaohongshu.pageIds).toEqual([])
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('imports portable files with fresh identifiers and remapped page order', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'moliu-cards-'))
    try {
      const store = new PublishCardStore(directory)
      const source = sampleGroup()
      source.forms.xiaohongshu.pageIds = [source.pages[1].id, source.pages[0].id]
      source.deliveries.push({
        id: crypto.randomUUID(), platform: 'xiaohongshu', status: 'published', createdAt: new Date().toISOString(),
        title: source.forms.xiaohongshu.title, form: source.forms.xiaohongshu, pageIds: source.pages.map(page => page.id),
        groupUpdatedAt: '2026-01-01T00:00:00.000Z'
      })
      const imported = store.importJson(JSON.stringify({ schemaVersion: 1, kind: 'publish-card-group', title: source.title, pages: source.pages, forms: source.forms, deliveries: source.deliveries }))
      expect(imported.id).not.toBe(source.id)
      expect(imported.pages.map(page => page.id)).not.toEqual(source.pages.map(page => page.id))
      expect(imported.forms.xiaohongshu.pageIds).toEqual([imported.pages[1].id, imported.pages[0].id])
      expect(imported.deliveries).toEqual([])
      expect(imported.updatedAt).toBe('')
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('uses the optional persistence adapter', async () => {
    let content: string | null = null
    const store = new PublishCardStore('unused', {
      load: () => content,
      save: value => { content = value }
    })
    const saved = await store.save(sampleGroup())
    expect(content).toContain(saved.id)
    expect((await store.read(saved.id))?.title).toBe('AI 工具实操')
  })
})

import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AppDatabase } from '../src/main/database.js'
import { ArticleLayoutService } from '../src/main/services/article-layout-service.js'
import { WechatPublishService } from '../src/main/services/wechat-publish-service.js'
import { PublishCardStore } from '../src/main/services/publish-card-store.js'
import { adoptedArticleImages } from '../src/main/services/adopted-article-images.js'
import { currentDigest, digestNeedsReview } from '../src/shared/publish-digest.js'
import { createCardGroup, validPublishedUrl, type CardDelivery } from '../src/shared/publish-cards.js'
import type { KeyStore } from '../src/main/security/key-store.js'
import type { VisualAssetService } from '../src/main/services/visual-asset-service.js'

vi.mock('electron', () => ({ dialog: {} }))
afterEach(() => vi.unstubAllGlobals())

const first = { rawMarkdown: '# 非常非常长的标题不应当直接变成摘要\n\n本周六请从东门入场，记得带好证件和准考证。', currentVersionId: 'v1', versionCount: 1 }
const third = { rawMarkdown: first.rawMarkdown.replace('东门', '西门'), currentVersionId: 'v3', versionCount: 3 }

describe('交付前的版本与材料核对', () => {
  it('占位复制也只接受公众号稿，拒绝跨平台 IPC', async () => {
    const db = new AppDatabase(':memory:')
    try {
      const article = db.saveArticle({ rawMarkdown: first.rawMarkdown, source: 'manual', status: 'draft', materialIds: [], manualOutline: '' })
      const layout = new ArticleLayoutService(db).create({ articleId: article.id, platform: 'web' })
      await expect(publisher(db).prepareClipboard(layout.id, 'placeholders')).rejects.toThrow('微信公众号')
    } finally { db.close() }
  })
  it('只采用选中封面和正文图片，保留正文次序，忽略链接、示例代码、重复图和未采用候选', () => {
    const inventory = [4, 3, 2, 1].map(id => ({
      id: String(id), kind: id === 4 || id === 1 ? 'cover' as const : 'inline' as const, fileName: id + '.png'
    }))
    const image = (n: number) => '![配图](moliu-asset://assets/' + n + '.png)'
    const markdown = ['[链接](moliu-asset://assets/4.png)', '`' + image(4) + '`', image(2), image(1), image(3), image(2)].join('\n\n')
    expect(adoptedArticleImages(markdown, inventory, '1').map(item => item.id)).toEqual(['1', '2', '3'])
    expect(adoptedArticleImages('未应用任何图片', inventory)).toEqual([])
    expect(() => adoptedArticleImages(image(5), inventory)).toThrow('正文配图')
    expect(() => adoptedArticleImages(markdown, inventory, '3')).toThrow('封面')
  })

  it('标题自动暂存不冻结默认摘要；自填、旧版未知来源需核对而不覆盖；清空保留为空', () => {
    const v1 = currentDigest(first)
    expect(v1.digest).toContain('东门')
    expect(currentDigest(third, v1)).toMatchObject({ digest: expect.stringContaining('西门'), digestVersionId: 'v3' })
    const manual = { ...v1, digest: '人写的特殊摘要', digestSource: 'manual' as const }
    expect(currentDigest(third, manual)).toEqual(manual)
    expect(digestNeedsReview(third, currentDigest(third, manual))).toBe(true)
    expect(digestNeedsReview(third, currentDigest(third, { digest: '旧版本备注' }))).toBe(true)
    expect(digestNeedsReview(third, { ...manual, digestVersionId: 'v3' })).toBe(false)
    expect(currentDigest(third, { ...manual, digest: '' }).digest).toBe('')
  })

  it('发布链接拒绝本地路径、空值及其他域名；导出目录单独保留', async () => {
    let content: string | null = null
    const store = new PublishCardStore('', { load: () => content, save: value => { content = value } })
    const group = await store.save(groupWithImage())
    const item: CardDelivery = { ...deliveryFor(group), platform: 'xiaohongshu', status: 'exported', reference: 'D:\\发布包' }
    await store.recordDelivery(group.id, group.updatedAt, item)
    for (const link of ['', 'D:\\发布包', '/home/user/exports', 'http://www.xiaohongshu.com/note', 'https://xiaohongshu.com.invalid/note', 'https://mp.weixin.qq.com/s/a']) {
      expect(validPublishedUrl('xiaohongshu', link)).toBe(false)
      await expect(store.resolveDelivery(group.id, item.id, 'published', link)).rejects.toThrow('HTTPS')
    }
    const url = 'https://www.xiaohongshu.com/explore/123'
    expect((await store.resolveDelivery(group.id, item.id, 'published', url)).deliveries[0])
      .toMatchObject({ status: 'published', url, reference: item.reference })
  })

  it('重建同来源小绿书卡片组也不能绕过待核对状态；确认未收到后允许再试', async () => {
    let content: string | null = null
    const store = new PublishCardStore('', { load: () => content, save: value => { content = value } })
    const a = await store.save(groupWithImage())
    const b = await store.save({ ...groupWithImage(), source: a.source })
    const unknown = deliveryFor(a)
    await store.recordDelivery(a.id, a.updatedAt, unknown)
    await expect(store.recordDelivery(b.id, b.updatedAt, deliveryFor(b))).rejects.toThrow('待核对')
    await store.resolveDelivery(a.id, unknown.id, 'failed', '草稿箱未收到')
    expect((await store.recordDelivery(b.id, b.updatedAt, deliveryFor(b))).deliveries[0].status).toBe('unknown')
  })

  it('两个实例同时通过预检，写入前原子占位仍只允许一笔未确认请求', async () => {
    const db = new AppDatabase(':memory:')
    try {
      const saved = db.saveArticle({ rawMarkdown: third.rawMarkdown, source: 'manual', status: 'draft', materialIds: [], manualOutline: '' })
      const layout = new ArticleLayoutService(db).create({ articleId: saved.id, platform: 'wechat' })
      db.saveWechatPublishChannel({ appId: 'wx-a', enabled: true }, Buffer.from('fake'))
      const input = { articleId: saved.id, layoutId: layout.id, thumbMediaId: 'local-cover', appId: 'wx-a' }
      let writes = 0, waiting = 0
      let release!: () => void
      const together = new Promise<void>(resolve => { release = resolve })
      vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        if (url.includes('token?')) {
          if (++waiting === 2) release()
          await together
          return Response.json({ access_token: 'test', expires_in: 7200 })
        }
        writes++
        throw new Error('receipt dropped')
      }))
      const attempts = await Promise.all([publisher(db).pushDraft(input), publisher(db).pushDraft(input)])
      expect(attempts.filter(record => record.status === 'unknown')).toHaveLength(1)
      expect(attempts.find(record => record.status === 'failed')?.errorMessage).toContain('待确认')
      expect(writes).toBe(1)
    } finally { db.close() }
  })

  it('草稿回执丢失：删除稿件、重启、重新排版和重试另一条失败记录都不能重复发送，核对后才能恢复', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'moliu-gate-'))
    const path = join(dir, 'work.db')
    let db = new AppDatabase(path)
    try {
      const saved = db.saveArticle({ rawMarkdown: third.rawMarkdown, source: 'manual', status: 'draft', materialIds: [], manualOutline: '' })
      const layout = new ArticleLayoutService(db).create({ articleId: saved.id, platform: 'wechat' })
      db.saveWechatPublishChannel({ appId: 'wx-a', enabled: true }, Buffer.from('fake'))
      let service = publisher(db)
      const input = { articleId: saved.id, layoutId: layout.id, thumbMediaId: 'local-cover', appId: 'wx-a' }
      let writes = 0
      vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        if (url.includes('token?')) return Response.json({ access_token: 'test', expires_in: 7200 })
        writes++
        if (writes === 1) return Response.json({ errcode: 45009 })
        if (writes === 2) throw new Error('ACK lost')
        return Response.json({ media_id: 'draft' })
      }))
      await expect(service.pushDraft({ ...input, ...currentDigest(first) })).rejects.toThrow('摘要')
      expect(writes).toBe(0)
      const failed = await service.pushDraft(input)
      const unknown = await service.pushDraft(input)
      expect(unknown.status).toBe('unknown')
      const remaining = service.resolveUnknown({ id: unknown.id, decision: 'unresolved', note: '尚未确认', expectedUpdatedAt: unknown.updatedAt, remoteId: 'must-not-unlock' })
      expect(remaining.externalDraftId).toBeFalsy()
      const recorded = db.workflow.getResolution(unknown.id)
      const snapshot = db.workflow.getSnapshot(unknown.id)
      expect(recorded).toBeDefined()
      expect(snapshot).toBeDefined()
      expect(() => db.removeArticleLayout(layout.id)).toThrow('交付记录')
      expect(() => db.removeArticle(saved.id)).toThrow('交付记录')
      db.close()
      db = new AppDatabase(path)
      service = publisher(db)
      const relayout = new ArticleLayoutService(db).create({ articleId: saved.id, platform: 'wechat' })
      await expect(service.pushDraft({ ...input, layoutId: relayout.id })).rejects.toThrow('待确认')
      await expect(service.retry(failed.id)).rejects.toThrow('待确认')
      expect(db.workflow.hasUnconfirmedDraft(saved.id, saved.currentVersionId, 'wx-b')).toBe(false)
      expect(db.workflow.getResolution(unknown.id)).toEqual(recorded)
      expect(db.workflow.getSnapshot(unknown.id)).toEqual(snapshot)
      expect(db.getArticleLayout(layout.id)?.id).toBe(layout.id)
      expect(() => db.removeArticleLayout(layout.id)).toThrow('交付记录')
      expect(() => db.removeArticle(saved.id)).toThrow('交付记录')
      expect((await service.preflight({ ...input, layoutId: relayout.id })).ready).toBe(false)
      db.removeArticleLayout(relayout.id)
      expect(db.getArticleLayout(relayout.id)).toBeNull()
      expect((await service.preflight(input)).ready).toBe(false)
      expect(writes).toBe(2)
      service.resolveUnknown({ id: unknown.id, decision: 'not-received', note: '已在该模拟账号核对未收到', expectedUpdatedAt: remaining.updatedAt })
      expect((await service.retry(unknown.id)).status).toBe('draft')
      expect(writes).toBe(3)
      expect(() => db.removeArticleLayout(layout.id)).toThrow('交付记录')
    } finally { db.close(); rmSync(dir, { recursive: true, force: true }) }
  })
})

function publisher(db: AppDatabase) {
  return new WechatPublishService(db, { readWechatPublishSecret: () => 'fake' } as unknown as KeyStore, {} as VisualAssetService, 'http://127.0.0.1:1')
}

function groupWithImage() {
  const group = createCardGroup()
  group.source = { articleId: crypto.randomUUID(), versionId: crypto.randomUUID() }
  group.pages.push({ id: crypto.randomUUID(), title: '封面', text: '手动创建的卡片', type: 'cover' })
  return group
}

function deliveryFor(group: ReturnType<typeof createCardGroup>): CardDelivery {
  return { id: crypto.randomUUID(), platform: 'wechat-newspic', status: 'unknown', appId: 'wx-a',
    createdAt: new Date().toISOString(), title: '测试', form: group.forms['wechat-newspic'],
    pageIds: group.pages.map(item => item.id), groupUpdatedAt: group.updatedAt }
}

import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppDatabase } from '../src/main/database.js'
import { ArticleLayoutService } from '../src/main/services/article-layout-service.js'
import { TitleDigestService } from '../src/main/services/title-digest-service.js'
import { VisualAssetService } from '../src/main/services/visual-asset-service.js'
import { WechatPublishService } from '../src/main/services/wechat-publish-service.js'
import { UnsavedDraftError } from '../src/main/repositories/workflow-repository.js'
import type { KeyStore } from '../src/main/security/key-store.js'
import type { ModelGateway } from '../src/main/gateway/model-gateway.js'
import type { PromptRegistry } from '../src/main/gateway/prompt-registry.js'

vi.mock('electron', () => ({ dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) } }))

const databases: AppDatabase[] = []
function database(): AppDatabase { const db = new AppDatabase(':memory:'); databases.push(db); return db }
function article(db: AppDatabase, markdown = '# 原标题\n\n正文内容') {
  return db.saveArticle({ rawMarkdown: markdown, source: 'manual', status: 'draft', materialIds: [], manualOutline: '' })
}
function titleService(db: AppDatabase) { return new TitleDigestService(db, {} as ModelGateway, {} as PromptRegistry) }
afterEach(() => { for (const db of databases.splice(0)) { try { db.close() } catch { /* ignore */ } } vi.restoreAllMocks() })

describe('TitleDigestService.applyTitleAndDigest (Req 8)', () => {
  it('改一级标题保存新版本，并把摘要写入发布表单同时保留其它字段', () => {
    const db = database(); const saved = article(db)
    db.workflow.saveForm({ articleId: saved.id, layoutId: '', appId: 'wx', coverAssetId: '', thumbMediaId: 'm', author: '作者', digest: '', contentSourceUrl: '' })
    const result = titleService(db).applyTitleAndDigest({ articleId: saved.id, title: '## 新标题', digest: '新摘要', expectedVersionId: saved.currentVersionId })
    expect(result.article.rawMarkdown.startsWith('# 新标题')).toBe(true)
    expect(result.article.currentVersionId).not.toBe(saved.currentVersionId)
    expect(db.workflow.getForm(saved.id)).toMatchObject({ digest: '新摘要', author: '作者', appId: 'wx', thumbMediaId: 'm' })
  })

  it('正文无一级标题时补在开头', () => {
    const db = database(); const saved = article(db, '只有正文')
    const result = titleService(db).applyTitleAndDigest({ articleId: saved.id, title: '补标题', expectedVersionId: saved.currentVersionId })
    expect(result.article.rawMarkdown).toBe('# 补标题\n\n只有正文')
  })

  it('版本冲突拒绝，且不写入摘要', () => {
    const db = database(); const saved = article(db)
    db.saveArticle({ ...saved, rawMarkdown: '# 别处改过', source: 'manual' })
    expect(() => titleService(db).applyTitleAndDigest({ articleId: saved.id, title: '新标题', digest: '摘要', expectedVersionId: saved.currentVersionId })).toThrow()
    expect(db.workflow.getForm(saved.id)?.digest ?? '').toBe('')
  })

  it('有未保存草稿时抛 UnsavedDraftError', () => {
    const db = database(); const saved = article(db)
    db.workflow.saveDraft({ articleId: saved.id, baseVersionId: saved.currentVersionId, content: '未保存修改' })
    expect(() => titleService(db).applyTitleAndDigest({ articleId: saved.id, title: 'x', expectedVersionId: saved.currentVersionId })).toThrow(UnsavedDraftError)
  })
})

describe('TitleDigestService.adoptCandidate (Req 8)', () => {
  it('候选已有新版本或不属于原文章时拒绝', () => {
    const db = database(); const original = article(db); const stranger = article(db, '# 无关稿')
    const service = titleService(db)
    expect(() => service.adoptCandidate({ articleId: original.id, candidateId: stranger.id, expectedVersionId: original.currentVersionId, expectedCandidateVersionId: 'stale' })).toThrow('候选已有新版本')
    expect(() => service.adoptCandidate({ articleId: original.id, candidateId: stranger.id, expectedVersionId: original.currentVersionId, expectedCandidateVersionId: stranger.currentVersionId })).toThrow('该候选不属于原文章')
    expect(db.getArticle(original.id)?.currentVersionId).toBe(original.currentVersionId)
  })
})

describe('ArticleLayoutService.create 主题校验 (Req 8)', () => {
  it('内置主题不存在时拒绝，custom 与缺省放行', () => {
    const db = database(); const saved = article(db)
    const service = new ArticleLayoutService(db)
    expect(() => service.create({ articleId: saved.id, platform: 'web', themeId: 'no-such-theme' })).toThrow('排版主题不存在')
    expect(service.create({ articleId: saved.id, platform: 'web' }).id).toBeTruthy()
    expect(service.create({ articleId: saved.id, platform: 'web', themeId: 'custom', customCss: 'p{color:red}' }).id).toBeTruthy()
  })
})

describe('WechatPublishService.pushDraft 渲染级检测 (Req 8)', () => {
  function publisher(db: AppDatabase, renderCheck?: (html: string) => Promise<Array<{ message: string }>>) {
    db.saveWechatPublishChannel({ appId: 'wx-test', enabled: true }, Buffer.from('secret'))
    return new WechatPublishService(db, { readWechatPublishSecret: () => 'secret' } as unknown as KeyStore, {} as VisualAssetService, 'https://example.invalid', renderCheck)
  }

  it('wechat 排版稿检测出问题时在推送前中止', async () => {
    const db = database(); const saved = article(db)
    const layout = new ArticleLayoutService(db).create({ articleId: saved.id, platform: 'wechat' })
    const check = vi.fn(async () => [{ message: '表格溢出' }])
    await expect(publisher(db, check).pushDraft({ articleId: saved.id, layoutId: layout.id, thumbMediaId: 'c' })).rejects.toThrow('渲染级检测未通过（真实浏览器测量）：表格溢出')
    expect(check).toHaveBeenCalledTimes(1)
  })

  it('非 wechat 排版稿不做检测', async () => {
    const db = database(); const saved = article(db)
    const layout = new ArticleLayoutService(db).create({ articleId: saved.id, platform: 'web' })
    const check = vi.fn(async () => [{ message: '不应被调用' }])
    await publisher(db, check).pushDraft({ articleId: saved.id, layoutId: layout.id, thumbMediaId: 'c' }).catch(() => undefined)
    expect(check).not.toHaveBeenCalled()
  })
})

describe('VisualAssetService.generatePackImages (Req 8)', () => {
  it('只补齐未出图的槽位并选定封面资产，保留表单其它字段', async () => {
    const db = database(); const saved = article(db)
    const pack = db.saveVisualPack({
      articleId: saved.id, articleVersionId: saved.currentVersionId, articleStatusSnapshot: saved.status, providerId: 'p', model: 'm',
      cover: { visual: 'v', overlayText: '', prompt: '封面提示' },
      inlineImages: [{ location: 'a', purpose: '', ratio: '1:1', prompt: '图一', alt: '' }, { location: 'b', purpose: '', ratio: '16:9', prompt: '图二', alt: '' }],
      releaseImages: [], rawXml: ''
    })
    db.workflow.saveForm({ articleId: saved.id, layoutId: '', appId: 'wx', coverAssetId: '', thumbMediaId: '', publishTitle: '保留发布标题', author: '作者', digest: '摘要', contentSourceUrl: '' })
    db.saveVisualAsset({ packId: pack.id, kind: 'inline', slot: 0, prompt: '图一', fileName: 'a.png', source: 'imported' })
    const service = new VisualAssetService(db, {} as ModelGateway, 'unused')
    const generate = vi.spyOn(service, 'generate').mockImplementation(async (input) => db.saveVisualAsset({ packId: input.packId, kind: input.kind, slot: input.slot ?? 0, prompt: input.prompt, fileName: `${input.kind}${input.slot}.png`, source: 'generated' }))
    const result = await service.generatePackImages({ packId: pack.id, providerId: 'p', model: 'img' })
    expect(generate.mock.calls.map(call => `${call[0].kind}:${call[0].slot}`).sort()).toEqual(['cover:0', 'inline:1'])
    expect(result).toMatchObject({ generated: 2, skipped: 1, failed: [], cancelled: false })
    const cover = db.listVisualAssets(pack.id).find(asset => asset.kind === 'cover')!
    expect(result.coverAssetId).toBe(cover.id)
    expect(db.workflow.getForm(saved.id)).toMatchObject({ coverAssetId: cover.id, publishTitle: '保留发布标题', author: '作者', digest: '摘要', appId: 'wx' })
  })

  it('单张失败不影响其它张；取消后不再发起新请求', async () => {
    const db = database(); const saved = article(db)
    const pack = db.saveVisualPack({
      articleId: saved.id, articleVersionId: saved.currentVersionId, articleStatusSnapshot: saved.status, providerId: 'p', model: 'm',
      cover: { visual: '', overlayText: '', prompt: '封面' }, inlineImages: [{ location: 'a', purpose: '', ratio: '1:1', prompt: '图一', alt: '' }], releaseImages: [], rawXml: ''
    })
    const service = new VisualAssetService(db, {} as ModelGateway, 'unused')
    const controller = new AbortController()
    let calls = 0
    vi.spyOn(service, 'generate').mockImplementation(async (input) => {
      calls += 1
      if (input.kind === 'cover') throw new Error('供应商错误')
      controller.abort()
      return db.saveVisualAsset({ packId: input.packId, kind: input.kind, slot: 0, prompt: input.prompt, fileName: 'x.png', source: 'generated' })
    })
    const result = await service.generatePackImages({ packId: pack.id, providerId: 'p', model: 'img', concurrency: 1, signal: controller.signal })
    expect(result.failed).toHaveLength(1)
    expect(result.failed[0]).toContain('封面')
    expect(calls).toBe(2)
    expect(result.generated).toBe(1)
  })
})

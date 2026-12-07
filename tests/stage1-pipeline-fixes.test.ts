import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() }
}))

import { AppDatabase } from '../src/main/database.js'
import { ArticleGenerator } from '../src/main/services/article-generator.js'
import { ReviewService } from '../src/main/services/review-service.js'
import { VisualStudioService } from '../src/main/services/visual-studio-service.js'
import { TitleDigestService } from '../src/main/services/title-digest-service.js'
import { LayoutPlanService } from '../src/main/services/layout-plan-service.js'
import { validateWechatLayout } from '../src/main/services/layout-validator.js'
import { WechatPublishService } from '../src/main/services/wechat-publish-service.js'
import { parsePublishCardsJson } from '../src/main/services/publish-card-generation.js'
import { PublishCardStore } from '../src/main/services/publish-card-store.js'
import { visualStyleInputSchema } from '../src/main/ipc-visual-studio.js'
import { cardStepNumberAt, renderPublishCardDocument } from '../src/shared/publish-card-template.js'
import { filterActiveVisualAssets, type VisualPlan } from '../src/shared/visual-studio.js'
import { createAccountFields } from '../src/shared/domain.js'
import type { VisualAsset } from '../src/shared/contracts.js'
import type { ModelGateway } from '../src/main/gateway/model-gateway.js'
import type { UnifiedRequest, UnifiedResponse } from '../src/main/gateway/types.js'
import type { KeyStore } from '../src/main/security/key-store.js'
import type { VisualAssetService } from '../src/main/services/visual-asset-service.js'
import { makePromptRegistryStub } from './helpers/prompt-registry-stub.js'

const PROVIDER_ID = 'p-stage1'
const MODEL_ID = 'mock-stage1'

function seedProvider(database: AppDatabase): void {
  database.saveProvider({
    id: PROVIDER_ID,
    displayName: '阶段1测试供应商',
    protocol: 'openai-compatible',
    baseUrl: 'http://127.0.0.1:9999/v1',
    defaultModel: MODEL_ID,
    enabled: true,
    isRelay: false,
    capabilities: { chat: true, jsonMode: true, streaming: false, vision: false, image: false },
    models: [{ modelId: MODEL_ID, displayName: MODEL_ID, reasoningVariants: [], isDefault: true, enabled: true }]
  })
}

function makeGateway(handler: (request: UnifiedRequest) => string | Promise<string>): ModelGateway {
  return {
    chat: vi.fn(async (request: UnifiedRequest): Promise<UnifiedResponse> => {
      const content = await handler(request)
      const tag = request.extractBlock?.tag
      const matched = tag ? new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(content) : null
      return {
        providerId: request.providerId,
        model: request.model ?? MODEL_ID,
        content,
        extracted: matched?.[1]?.trim(),
        extractionMatched: Boolean(matched),
        finishReason: 'stop',
        promptTokens: 20,
        completionTokens: 40,
        latencyMs: 5,
        jsonModeSimulated: false
      }
    })
  } as unknown as ModelGateway
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('阶段 1 P0 断链修复回归验证', () => {
  it('手动编辑选题时保留原有三维评估结果', () => {
    const database = new AppDatabase(':memory:')
    const assessment = {
      appeal: 88,
      differentiation: 92,
      feasibility: 85,
      reason: '切入点差异化强，素材可得性高'
    }
    const created = database.saveTopic({
      seedKeyword: 'AI 写作流',
      accountIds: [],
      relatedHotIds: [],
      status: 'draft',
      fields: { 选题标题: '初版标题' },
      source: 'ai',
      assessment
    })
    expect(created.assessment?.appeal).toBe(88)

    const edited = database.saveTopic({
      id: created.id,
      seedKeyword: created.seedKeyword,
      accountIds: created.accountIds,
      relatedHotIds: created.relatedHotIds,
      status: 'draft',
      fields: { 选题标题: '手动微调后的标题' },
      source: 'manual'
    })
    expect(edited.fields['选题标题']).toBe('手动微调后的标题')
    expect(edited.assessment).toEqual(assessment)
  })

  it('评审改稿在原文章直接产出 V2 且框架被删时仍可顺利应用，不再触发引用主键冲突', async () => {
    const database = new AppDatabase(':memory:')
    seedProvider(database)
    const prompts = makePromptRegistryStub()
    const account = database.saveAccount({
      fields: createAccountFields({ 账号名称: '测试号', 领域: '效率工具' }),
      wizardAnswers: [],
      status: 'locked',
      source: 'manual'
    })
    const framework = database.saveFramework({
      accountId: account.id,
      materialIds: [],
      manualTopic: 'AI 流程拆解',
      status: 'locked',
      sections: [{ name: '标题', content: 'AI 流程拆解' }, { name: '正文', content: '核心逻辑' }]
    })
    const article = database.saveArticle({
      accountId: account.id,
      frameworkId: framework.id,
      materialIds: [],
      manualOutline: '',
      status: 'draft',
      rawMarkdown: '# AI 流程拆解\n\n第一版正文内容较简略。',
      source: 'generate'
    })
    database.createArtifactReference({
      sourceType: 'account-profile',
      sourceId: account.id,
      sourceVersionId: account.currentVersionId,
      sourceStatusSnapshot: account.status,
      targetType: 'article',
      targetId: article.id
    })

    // 删除关联框架，模拟中途清理旧框架后仍对文章执行评审改稿
    database.removeFramework(framework.id)

    const role = database.listReviewRoles()[0]
    const task = database.createReviewTask({
      articleId: article.id,
      articleVersionId: article.currentVersionId,
      articleVersionNumber: article.versionCount,
      roleIds: [role.id]
    })
    database.addReviewOpinion({
      taskId: task.id,
      role,
      providerId: PROVIDER_ID,
      model: MODEL_ID,
      dimensions: role.dimensions,
      overallSuggestion: '补充案例细节',
      rawXml: '<评审意见/>',
      extractionMatched: true,
      problems: [{
        position: '第一段',
        severity: 'high',
        issue: '缺少案例',
        suggestion: '补充一个真实场景案例',
        adopted: true,
        isManual: false
      }]
    })
    database.finishReviewTask(task.id, 'completed', [])

    const gateway = makeGateway(() => '# AI 流程拆解\n\n第一版正文内容已补充具体案例。')
    const articles = new ArticleGenerator(database, gateway, prompts)
    const reviews = new ReviewService(database, gateway, articles)

    const revised = await reviews.apply(task.id, PROVIDER_ID, MODEL_ID)
    expect(revised.id).toBe(article.id)
    expect(revised.versionCount).toBe(2)
    expect(revised.rawMarkdown).toContain('具体案例')
    expect(database.getReviewTask(task.id)?.status).toBe('applied')
  })

  it('保存文章新版本时自动清理与旧正文一致的幽灵工作草稿，同时保留真实未保存改动', () => {
    const database = new AppDatabase(':memory:')
    const article = database.saveArticle({
      materialIds: [],
      manualOutline: '',
      status: 'draft',
      rawMarkdown: '# 标题\n\n原文内容',
      source: 'manual'
    })

    // 用户误改后又改回原文，留下干净的残留 work_draft
    const cleanDraft = database.workflow.saveDraft({
      articleId: article.id,
      content: '# 标题\n\n原文内容',
      baseVersionId: article.currentVersionId,
      expectedRevision: 0
    })
    expect(cleanDraft.revision).toBe(1)

    const v2 = database.saveArticle({
      ...article,
      rawMarkdown: '# 标题\n\n第二版内容',
      source: 'manual'
    })
    expect(v2.versionCount).toBe(2)
    expect(database.workflow.getDraft(article.id)).toBeNull()

    // 真实脏草稿不被自动清理
    database.workflow.saveDraft({
      articleId: article.id,
      content: '# 标题\n\n未保存的手改内容',
      baseVersionId: v2.currentVersionId,
      expectedRevision: 0
    })
    database.saveArticle({
      ...v2,
      rawMarkdown: '# 标题\n\n第三版内容',
      source: 'manual'
    })
    expect(database.workflow.getDraft(article.id)?.content).toContain('未保存的手改内容')
  })

  it('配图风格 Schema 放行 extra 自定义字段，手动建方案与废图过滤正常工作', () => {
    const parsed = visualStyleInputSchema.parse({
      name: '胶片杂志风',
      description: '低饱和胶片颗粒',
      colors: '暖米色、墨绿',
      medium: '35mm 胶片摄影',
      composition: '留白居中',
      avoid: '文字、水印',
      references: [],
      extra: [{ id: 'f-1', name: '镜头感', value: '50mm 浅景深' }]
    })
    expect(parsed.extra).toHaveLength(1)
    expect(() => visualStyleInputSchema.parse({ ...parsed, unexpected: true })).toThrow()

    const database = new AppDatabase(':memory:')
    const article = database.saveArticle({
      materialIds: [],
      manualOutline: '',
      status: 'draft',
      rawMarkdown: '# 极简配图文章\n\n第一段正文。',
      source: 'manual'
    })
    const studio = new VisualStudioService(database, {} as unknown as ModelGateway, {} as unknown as VisualAssetService, tmpdir())
    const manualPlan = studio.createManualPlan(article.id)
    expect(manualPlan.pictures).toHaveLength(1)
    expect(manualPlan.pictures[0].kind).toBe('cover')

    const makeAsset = (id: string, packId: string, kind: 'cover' | 'inline'): VisualAsset => ({
      id, packId, kind, slot: 0, prompt: '', fileName: `${id}.png`, source: 'generated',
      url: `moliu-asset://${id}.png`, createdAt: '2026-06-01T00:00:00.000Z'
    })
    const planWithChoice: VisualPlan = {
      ...manualPlan,
      pictures: [{ ...manualPlan.pictures[0], selectedAssetId: 'a-selected' }]
    }
    const filtered = filterActiveVisualAssets([
      makeAsset('a-selected', manualPlan.id, 'cover'),
      makeAsset('a-rejected', manualPlan.id, 'cover'),
      makeAsset('a-manual', 'other-pack-id', 'inline')
    ], [planWithChoice])
    expect(filtered.map(a => a.id)).toEqual(['a-selected', 'a-manual'])
  })

  it('应用标题摘要时保留 publishTitle 并写入当前公众号 appId', () => {
    const database = new AppDatabase(':memory:')
    database.saveWechatPublishChannel({ appId: 'wx-live-123', enabled: true })
    const article = database.saveArticle({
      materialIds: [],
      manualOutline: '',
      status: 'draft',
      rawMarkdown: '# 原标题\n\n正文段落足够长，方便测试摘要。',
      source: 'manual'
    })
    database.workflow.saveForm({
      articleId: article.id,
      appId: 'wx-live-123',
      layoutId: 'layout-1',
      publishTitle: '我手改的推送标题',
      author: '作者甲',
      digest: '旧摘要',
      coverAssetId: 'cover-1',
      thumbMediaId: '',
      contentSourceUrl: ''
    })

    const service = new TitleDigestService(database, {} as unknown as ModelGateway, makePromptRegistryStub())
    service.applyTitleAndDigest({
      articleId: article.id,
      title: '新正文标题',
      digest: '新AI摘要',
      expectedVersionId: article.currentVersionId
    })

    const form = database.workflow.getForm(article.id)
    expect(form?.appId).toBe('wx-live-123')
    expect(form?.publishTitle).toBe('我手改的推送标题')
    expect(form?.coverAssetId).toBe('cover-1')
    expect(form?.digest).toBe('新AI摘要')
  })

  it('公众号排版校验按可见字数与 1MB 字节限制判长，不再误杀带内联样式的正常长文', () => {
    const styledParagraph = '<p style="font-size:15px;line-height:1.8;color:#333333;margin:0 0 18px 0;letter-spacing:0.05em;">正常中文正文段落，用于验证带内联样式的长文章不会被错误拦截。</p>'
    const normalStyledHtml = styledParagraph.repeat(180) // > 25,000 raw HTML chars, ~5,400 visible chars, < 50KB
    expect(normalStyledHtml.length).toBeGreaterThan(20_000)
    expect(validateWechatLayout({ html: normalStyledHtml, title: '长文标题' }).some(v => v.rule === 'content-too-long')).toBe(false)

    const hugePlainTextHtml = `<p>${'中'.repeat(20_050)}</p>`
    expect(validateWechatLayout({ html: hugePlainTextHtml, title: '超字数' }).some(v => v.rule === 'content-too-long')).toBe(true)

    const hugeHtmlBytes = `<p style="${'x'.repeat(1_050_000)}">短正文</p>`
    expect(validateWechatLayout({ html: hugeHtmlBytes, title: '超体积' }).some(v => v.rule === 'content-too-long')).toBe(true)
  })

  it('公众号 freepublish 失败或超时时保留 externalDraftId 不被清空', async () => {
    const database = new AppDatabase(':memory:')
    database.saveWechatPublishChannel({ appId: 'wx-test', enabled: true })
    const article = database.saveArticle({ materialIds: [], manualOutline: '', status: 'locked', rawMarkdown: '# 标题\n\n正文', source: 'manual' })
    const layout = database.saveArticleLayout({
      articleId: article.id, articleVersionId: article.currentVersionId, articleStatusSnapshot: 'locked',
      platform: 'wechat', title: '排版稿', html: '<p>正文</p>', plainText: '正文'
    })
    const pub = database.createPublication({
      articleId: article.id, articleVersionId: article.currentVersionId, layoutId: layout.id,
      channelId: 'wechat-official', status: 'draft', title: '标题', thumbMediaId: 'thumb-1', externalDraftId: 'DRAFT-KEEP-1'
    })
    const service = new WechatPublishService(database, { readWechatPublishSecret: () => 'sec' } as unknown as KeyStore, {} as never, 'https://api.weixin.qq.com')
    vi.stubGlobal('fetch', vi.fn(async (url: unknown) => {
      const path = String(url)
      if (path.includes('/cgi-bin/token')) return Response.json({ access_token: 'tok', expires_in: 7200 })
      if (path.includes('/freepublish/submit')) return Response.json({ errcode: 48001, errmsg: 'api unauthorized' })
      throw new Error(`unexpected ${path}`)
    }))

    await expect(service.freepublish({ publicationId: pub.id }, { attempts: 1, pollIntervalMs: 1 })).rejects.toThrow()
    expect(database.getPublication(pub.id)?.externalDraftId).toBe('DRAFT-KEEP-1')
  })

  it('AI 排版方案不双重转义账号定位，且开启 Skill 时从最终精修轮提取建议标注', async () => {
    const database = new AppDatabase(':memory:')
    seedProvider(database)
    const account = database.saveAccount({
      fields: createAccountFields({ 账号名称: '极客周刊', 领域: 'AI 工具' }),
      wizardAnswers: [],
      status: 'locked',
      source: 'manual'
    })
    const article = database.saveArticle({
      accountId: account.id,
      materialIds: [],
      manualOutline: '',
      status: 'draft',
      rawMarkdown: '# 排版测试\n\n第一段提出问题。\n\n第二段给出关键结论。',
      source: 'manual'
    })

    const capturedPrompts: string[] = []
    let call = 0
    const gateway = makeGateway((request) => {
      call += 1
      capturedPrompts.push(request.messages.map(m => typeof m.content === 'string' ? m.content : '').join('\n'))
      if (call === 1) {
        return '<排版方案>\n推荐模板：editorial\n封面位：not-exist.png\n导读：第一轮导读\n标注：1 ｜ lead\n</排版方案>'
      }
      return '<排版方案>\n推荐模板：editorial\n导读：精修后导读\n标注：2 ｜ key\n</排版方案>'
    })

    const service = new LayoutPlanService(database, gateway, makePromptRegistryStub())
    const result = await service.generate({
      articleId: article.id,
      providerId: PROVIDER_ID,
      model: MODEL_ID,
      useSkill: true
    })

    expect(capturedPrompts[0]).toContain('<账号定位>')
    expect(capturedPrompts[0]).not.toContain('&lt;账号定位&gt;')
    expect(result.plan.leadIn).toBe('精修后导读')
    expect(result.suggestedAnnotations?.items).toEqual([
      expect.objectContaining({ kind: 'key' })
    ])
  })

  it('小红书图文保留多段换行、步骤卡递增编号，且支持删除卡片组', async () => {
    const parsed = parsePublishCardsJson(JSON.stringify({
      title: '多段换行测试',
      pages: [
        { type: 'cover', title: '封面标题', text: '副标题第一行\n副标题第二行' },
        { type: 'steps', title: '第一步', text: '1. 打开应用\n2. 点击生成' },
        { type: 'steps', title: '第二步', text: '检查结果并发布' }
      ],
      xiaohongshu: {
        title: '小红书标题',
        body: '第一段痛点\n\n第二段方法\n第三行补充',
        topics: '#效率 #AI',
        digest: ''
      },
      wechatNewspic: { title: '小绿书标题', body: '', topics: '', digest: '摘要内容' }
    }))

    expect(parsed.pages[0].text).toBe('副标题第一行\n副标题第二行')
    expect(parsed.pages[1].text).toBe('1. 打开应用\n2. 点击生成')
    expect(parsed.xiaohongshu.body).toBe('第一段痛点\n\n第二段方法\n第三行补充')

    const pages = parsed.pages.map((p, i) => ({ ...p, id: `page-${i}` }))
    expect(cardStepNumberAt(pages, 1)).toBe(1)
    expect(cardStepNumberAt(pages, 2)).toBe(2)
    expect(renderPublishCardDocument(pages[1], { stepNumber: cardStepNumberAt(pages, 1) })).toContain('>01<')
    expect(renderPublishCardDocument(pages[2], { stepNumber: cardStepNumberAt(pages, 2) })).toContain('>02<')

    const dir = await mkdtemp(join(tmpdir(), 'moliu-cards-remove-'))
    try {
      const store = new PublishCardStore(dir)
      const saved = await store.save({
        id: crypto.randomUUID(),
        title: '待删卡片组',
        pages: pages.map(p => ({ ...p, id: crypto.randomUUID() })),
        forms: { xiaohongshu: parsed.xiaohongshu, 'wechat-newspic': parsed.wechatNewspic },
        deliveries: [],
        updatedAt: ''
      })
      expect(await store.list()).toHaveLength(1)
      await store.remove(saved.id)
      expect(await store.list()).toHaveLength(0)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

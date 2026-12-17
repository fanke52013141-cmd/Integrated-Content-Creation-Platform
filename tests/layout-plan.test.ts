// AI 排版方案（轻编排）解析与落位测试：
// - 解析器：正常输出、字段缺失/半角分隔、锚点越界收敛、未知图片丢弃、重复插入点去重、extractBlock 未命中兜底
// - 落位：插入点/导读/互动语改写渲染输入 Markdown，且不改标题与代码块内容
// - 服务链路：mock 网关全链路（资产池收集、方案生成、随排版稿落库快照）
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseLayoutPlan } from '../src/main/services/layout-plan-parser.js'
import { applyLayoutPlan, ArticleLayoutService, renderLayoutMarkdown } from '../src/main/services/article-layout-service.js'
import { LayoutPlanService } from '../src/main/services/layout-plan-service.js'
import { AppDatabase } from '../src/main/database.js'
import { makePromptRegistryStub } from './helpers/prompt-registry-stub.js'
import { ModelGateway } from '../src/main/gateway/model-gateway.js'
import type { KeyStore } from '../src/main/security/key-store.js'
import type { LayoutPlan } from '../src/shared/contracts.js'
import { semanticCandidates } from '../src/main/services/layout-semantics.js'
import { generationOutcome } from '../src/main/services/generation-outcome.js'
import { editLayoutAnnotations, mergeLayoutSuggestions } from '../src/shared/layout-annotations.js'

const ASSETS = [
  { fileName: 'cover-a.png', kind: 'cover' as const, alt: '封面主视觉' },
  { fileName: 'inline-b.png', kind: 'inline' as const, alt: '注意力机制信息图' },
  { fileName: 'inline-c.png', kind: 'inline' as const, alt: '金句卡片' }
]
const THEMES = [{ id: 'wechat-green' }, { id: 'tech-blue' }]
const OPTIONS = { knownAssets: ASSETS, knownThemeIds: THEMES, paragraphCount: 5 }

const SAMPLE = [
  '配图插入点：',
  '  - 图片：inline-b.png ｜ 位置：第2段之后 ｜ 说明：信息图解释注意力机制',
  '  - 图片：inline-c.png ｜ 位置：结尾之前 ｜ 说明：金句卡片',
  '推荐模板：tech-blue ｜ 理由：账号偏科技理性',
  '封面位：cover-a.png ｜ 说明：21:9 首图',
  '导读：先别急——这篇文章给你三个视角的答案。',
  '结尾互动语：评论区聊聊你的看法。'
].join('\n')

describe('parseLayoutPlan', () => {
  it('解析标准输出：插入点、推荐模板、封面位、导读与互动语', () => {
    const { plan, warnings } = parseLayoutPlan(SAMPLE, OPTIONS)
    expect(warnings).toEqual([])
    expect(plan.insertions).toEqual([
      { assetFileName: 'inline-b.png', anchor: 'after-paragraph', paragraph: 2, note: '信息图解释注意力机制', alt: '注意力机制信息图' },
      { assetFileName: 'inline-c.png', anchor: 'before-ending', note: '金句卡片', alt: '金句卡片' }
    ])
    expect(plan.recommendedThemeId).toBe('tech-blue')
    expect(plan.recommendedReason).toBe('账号偏科技理性')
    expect(plan.coverAssetFileName).toBe('cover-a.png')
    expect(plan.leadIn).toContain('三个视角')
    expect(plan.closing).toContain('评论区')
  })

  it('兼容半角分隔符、路径前缀与「沿用」模板口径', () => {
    const raw = [
      '配图插入点：- 图片：assets/images/inline-b.png | 位置：文首 | 说明：开场图',
      '沿用：wechat-green ｜ 理由：用户已选',
      '封面位：无'
    ].join('\n')
    const { plan, warnings } = parseLayoutPlan(raw, OPTIONS)
    expect(warnings).toEqual([])
    expect(plan.insertions[0]).toMatchObject({ assetFileName: 'inline-b.png', anchor: 'leading' })
    expect(plan.recommendedThemeId).toBe('wechat-green')
    expect(plan.coverAssetFileName).toBeUndefined()
  })

  it('锚点越界收敛到最后一段并告警；无法识别的位置改为文末', () => {
    const { plan, warnings } = parseLayoutPlan([
      '配图插入点：',
      '- 图片：inline-b.png ｜ 位置：第9段之后 ｜ 说明：超界',
      '- 图片：inline-c.png ｜ 位置：段落中间 ｜ 说明：乱写'
    ].join('\n'), OPTIONS)
    expect(plan.insertions[0]).toMatchObject({ anchor: 'after-paragraph', paragraph: 5 })
    expect(plan.insertions[1]).toMatchObject({ anchor: 'before-ending' })
    expect(warnings).toHaveLength(2)
  })

  it('未知图片丢弃；重复引用同一张图只保留第一处；非封面资产不能占封面位', () => {
    const { plan, warnings } = parseLayoutPlan([
      '配图插入点：',
      '- 图片：ghost.png ｜ 位置：文首 ｜ 说明：不存在',
      '- 图片：inline-b.png ｜ 位置：第1段之后 ｜ 说明：首次',
      '- 图片：inline-b.png ｜ 位置：第3段之后 ｜ 说明：重复',
      '封面位：inline-b.png ｜ 说明：正文图冒充封面'
    ].join('\n'), OPTIONS)
    expect(plan.insertions.map((item) => item.assetFileName)).toEqual(['inline-b.png'])
    expect(plan.coverAssetFileName).toBeUndefined()
    expect(warnings.some((item) => item.includes('ghost.png'))).toBe(true)
    expect(warnings.some((item) => item.includes('封面'))).toBe(true)
  })

  it('推荐主题不在可用池时撤下推荐并保留理由', () => {
    const { plan } = parseLayoutPlan('推荐模板：不存在的主题 ｜ 理由：模型幻觉', OPTIONS)
    expect(plan.recommendedThemeId).toBeUndefined()
    expect(plan.recommendedReason).toContain('不在可用主题内')
  })

  it('空文本/纯噪音输出得到空方案且不抛错（人工模式兜底）', () => {
    const { plan, warnings } = parseLayoutPlan('模型自由发挥的前言\n没有键值行', OPTIONS)
    expect(plan.insertions).toEqual([])
    expect(warnings).toEqual([])
  })
})

describe('applyLayoutPlan', () => {
  const MARKDOWN = [
    '# 标题行保留原样',
    '',
    '第一段内容。',
    '',
    '第二段内容。',
    '',
    '第三段内容。'
  ].join('\n')

  it('无方案/空方案返回原文（零回归保证）', () => {
    expect(applyLayoutPlan(MARKDOWN, undefined)).toBe(MARKDOWN)
    expect(applyLayoutPlan(MARKDOWN, { insertions: [] })).toBe(MARKDOWN)
  })

  it('按锚点插入图片、文首导读与文末互动语，标题保持第一行', () => {
    const plan: LayoutPlan = {
      insertions: [
        { assetFileName: 'inline-b.png', anchor: 'after-paragraph', paragraph: 1, note: '信息图', alt: '注意力机制信息图' },
        { assetFileName: 'inline-c.png', anchor: 'before-ending', note: '金句', alt: '金句卡片' }
      ],
      leadIn: '导读钩子',
      closing: '互动语收尾'
    }
    const result = applyLayoutPlan(MARKDOWN, plan)
    const lines = result.split('\n')
    expect(lines[0]).toBe('# 标题行保留原样')
    expect(result).toContain('> 导读钩子')
    expect(result.indexOf('> 导读钩子')).toBeLessThan(result.indexOf('第一段内容。'))
    expect(result).toContain('![注意力机制信息图](moliu-asset://assets/inline-b.png)')
    expect(result.indexOf('第一段内容。')).toBeLessThan(result.indexOf('moliu-asset://assets/inline-b.png'))
    expect(result.indexOf('moliu-asset://assets/inline-b.png')).toBeLessThan(result.indexOf('第二段内容。'))
    expect(result).toContain('![金句卡片](moliu-asset://assets/inline-c.png)')
    expect(result).toContain('互动语收尾')
    expect(result.trimEnd().endsWith('互动语收尾')).toBe(true)
  })

  it('文首插入不会把首段吞进图片/引用段落（块间空行完整）', () => {
    const result = applyLayoutPlan(MARKDOWN, {
      insertions: [{ assetFileName: 'inline-b.png', anchor: 'leading', note: '', alt: '开场图' }],
      leadIn: '导读'
    })
    // 引用块必须独立成块：导读行之后紧跟图片行、图片行之后紧跟正文首段，各自以空行分隔
    const blocks = result.split(/\n\s*\n/).map((block) => block.trim())
    expect(blocks.some((block) => block.startsWith('> 导读'))).toBe(true)
    expect(blocks.some((block) => block.startsWith('![开场图]'))).toBe(true)
    expect(blocks.some((block) => block === '第一段内容。')).toBe(true)
  })

  it('代码块内的连续空行不被触碰，围栏内容逐字保留', () => {
    const withFence = ['# T', '', '```text', 'a', '', '', 'b', '```', '', '尾段'].join('\n')
    const result = applyLayoutPlan(withFence, { insertions: [], closing: '谢谢' })
    expect(result).toContain('a\n\n\nb')
  })

  it('逐段标注按原文边界包裹段落，并把该段的 AI 配图落在组件之后', () => {
    const source = '# 标题\n\n重复段落。\n\n中间段。\n\n重复段落。'
    const result = applyLayoutPlan(source, {
      insertions: [{ assetFileName: 'inline.png', anchor: 'after-paragraph', paragraph: 3, alt: '配图', note: '' }],
      annotations: { articleVersionId: 'source-version', items: [{ startLine: 6, kind: 'key' }, { startLine: 2, kind: 'lead' }] }
    })
    expect(result).toBe('# 标题\n\n::: lead\n重复段落。\n:::\n\n中间段。\n\n::: key\n重复段落。\n:::\n\n![配图](moliu-asset://assets/inline.png)')
    const output = renderLayoutMarkdown(result, 'wechat')
    expect(output.html).toContain('重点')
    expect(output.plainText).not.toContain(':::')
    expect(output.plainText.match(/重复段落。/g)).toHaveLength(2)
  })

  it('带方案的渲染产物包含插入图与导读（渲染管线串联）', () => {
    const plan: LayoutPlan = {
      insertions: [{ assetFileName: 'inline-b.png', anchor: 'after-paragraph', paragraph: 2, note: '', alt: '信息图' }],
      leadIn: '导读钩子',
      closing: '互动语'
    }
    const rendered = renderLayoutMarkdown(applyLayoutPlan(MARKDOWN, plan), 'wechat')
    expect(rendered.html).toContain('moliu-asset://assets/inline-b.png')
    expect(rendered.html).toContain('导读钩子')
    expect(rendered.html).toContain('互动语')
    // 标题进入元数据而非正文（公众号口径）
    expect(rendered.title).toBe('标题行保留原样')
    expect(rendered.html).not.toContain('<h1')
  })
})

describe('LayoutPlanService 全链路（mock 网关）', () => {
  const dbs: AppDatabase[] = []
  afterEach(() => { vi.unstubAllGlobals(); while (dbs.length) dbs.pop()!.close() })

  function setup(markdown: string) {
    const db = new AppDatabase(':memory:')
    dbs.push(db)
    const provider = db.saveProvider({ displayName: '测试', protocol: 'openai-compatible', baseUrl: 'http://127.0.0.1:1/v1', defaultModel: 'mock', enabled: true, isRelay: false,
      capabilities: { chat: true, streaming: false, jsonMode: false, vision: false, image: false },
      models: [{ modelId: 'mock', displayName: 'mock', reasoningVariants: [], isDefault: true, enabled: true }] }, Buffer.from('KEY'), 'mock')
    db.seedPrompts([{ key: 'layout.plan', title: '排版方案', description: '', template: '排版' }])
    db.updatePrompt('layout.plan', '排版', '', { providerId: provider.id, modelId: 'mock' })
    const article = db.saveArticle({ materialIds: [], manualOutline: '', status: 'draft', source: 'manual', rawMarkdown: markdown })
    const pack = db.saveVisualPack({ kind: 'manual', articleId: article.id, articleVersionId: article.currentVersionId, articleStatusSnapshot: 'draft',
      cover: { visual: '', prompt: '封面主视觉', overlayText: '' }, inlineImages: [{ location: '第2段', purpose: '信息图', ratio: '16:9', prompt: 'p', alt: '注意力机制信息图' }], releaseImages: [], rawXml: '' })
    db.saveVisualAsset({ packId: pack.id, kind: 'cover', slot: 0, prompt: '封面', fileName: 'cover-a.png', source: 'generated' })
    db.saveVisualAsset({ packId: pack.id, kind: 'inline', slot: 0, prompt: '信息图', fileName: 'inline-b.png', source: 'generated' })
    db.saveVisualAsset({ packId: pack.id, kind: 'release', slot: 0, prompt: '发布图', fileName: 'release-c.png', source: 'generated' })
    return { db, provider, article, pack }
  }

  const gatewayResponse = (extracted: string | undefined, extractionMatched: boolean) => ({
    chat: async () => ({ providerId: 'p', model: 'mock', content: '模型自由文本', extracted, extractionMatched, latencyMs: 1, jsonModeSimulated: false })
  })

  const ARTICLE = '# 全文标题\n\n第一段。\n\n第二段讲注意力机制。\n\n第三段收尾。'

  it('只允许当前明确绑定的供应商和模型，版本变化、解绑、失效都不发起调用', async () => {
    const { db, provider, article } = setup(ARTICLE)
    const chat = vi.fn(gatewayResponse('导读：测试', true).chat)
    const service = new LayoutPlanService(db, { chat } as unknown as ModelGateway, makePromptRegistryStub())
    const input = { articleId: article.id, providerId: provider.id, model: 'mock' }
    await expect(service.generate({ ...input, providerId: 'another' })).rejects.toThrow('绑定')
    await expect(service.generate({ ...input, model: 'another' })).rejects.toThrow('绑定')
    await expect(service.generate({ ...input, expectedArticleVersionId: 'older' })).rejects.toThrow('新版本')
    db.updatePrompt('layout.plan', '排版', '', null)
    await expect(service.generate(input)).rejects.toThrow('绑定')
    db.updatePrompt('layout.plan', '排版', '', { providerId: provider.id, modelId: 'mock' })
    db.saveProvider({ ...provider, enabled: false })
    await expect(service.generate(input)).rejects.toThrow('不可用')
    expect(chat).not.toHaveBeenCalled()
    expect(new ArticleLayoutService(db).create({ articleId: article.id, platform: 'wechat' }).plainText).toContain('第一段')
  })

  it('首轮默认只请求一次；勾选自检后回退未改善的轮次，不混入被拒绝的建议', async () => {
    const { db, provider, article } = setup(ARTICLE)
    const initial = '- 图片：unknown.png ｜ 位置：第2段之后\n封面位：unknown.png\n导读：首轮\n标注：1 ｜ key'
    const improved = '封面位：unknown.png\n导读：采纳轮\n标注：2 ｜ ok'
    const rejected = '封面位：unknown.png\n导读：回退轮\n标注：3 ｜ lead'
    const variants = [initial, initial, improved, rejected]
    const chat = vi.fn(() => gatewayResponse(variants.shift(), true).chat())
    const service = new LayoutPlanService(db, { chat } as unknown as ModelGateway, makePromptRegistryStub())
    const input = { articleId: article.id, providerId: provider.id, model: 'mock' }
    expect((await service.generate(input)).plan.leadIn).toBe('首轮')
    expect(chat).toHaveBeenCalledTimes(1)
    const result = await service.generate({ ...input, useSkill: true })
    expect(chat).toHaveBeenCalledTimes(4)
    expect(result.plan.leadIn).toBe('采纳轮')
    expect(result.warnings).toHaveLength(1)
    expect(result.skillTrace?.at(-1)?.improved).toBe(false)
    expect(result.suggestedAnnotations).toEqual({ articleVersionId: article.currentVersionId, items: [{ startLine: 4, kind: 'ok' }] })
  })

  it('首轮期间正文发生变化，不继续付费修正或交还旧方案', async () => {
    const { db, provider, article } = setup(ARTICLE)
    const chat = vi.fn(async () => {
      db.saveArticle({ ...article, source: 'manual', rawMarkdown: ARTICLE + '修改' })
      return gatewayResponse('封面位：unknown.png\n导读：旧版本', true).chat()
    })
    const service = new LayoutPlanService(db, { chat } as unknown as ModelGateway, makePromptRegistryStub())
    await expect(service.generate({ articleId: article.id, providerId: provider.id, model: 'mock', useSkill: true })).rejects.toThrow('新版本')
    expect(chat).toHaveBeenCalledTimes(1)
  })

  it('真实文本网关遇到限流不静默重发；用户仅确认了首轮请求', async () => {
    const { db, provider, article } = setup(ARTICLE)
    const fetch = vi.fn(async () => Response.json({ error: { message: 'busy' } }, { status: 429 }))
    vi.stubGlobal('fetch', fetch)
    const gateway = new ModelGateway(db, { read: () => 'test' } as unknown as KeyStore)
    const service = new LayoutPlanService(db, gateway, makePromptRegistryStub())
    await expect(service.generate({ articleId: article.id, providerId: provider.id, model: 'mock' })).rejects.toMatchObject({ status: 429 })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('小红书不接收隐藏的 AI 编排，正常排版和其他平台的主动方案不受影响', () => {
    const { db, article } = setup(ARTICLE)
    const service = new ArticleLayoutService(db)
    const input = { articleId: article.id, platform: 'xiaohongshu' as const, plan: { insertions: [], leadIn: '公众号专属' } }
    expect(() => service.create(input)).toThrow('小红书')
    expect(() => service.previewArticle(input)).toThrow('小红书')
    expect(db.listArticleLayouts(article.id)).toHaveLength(0)
    expect(service.create({ ...input, plan: undefined }).plainText).not.toContain('公众号专属')
    expect(service.create({ ...input, platform: 'web' }).plainText).toContain('公众号专属')
  })

  it('收集文章资产池（排除发布图），解析方案并按用户已选主题沿用', async () => {
    const { db, provider, article } = setup(ARTICLE)
    const service = new LayoutPlanService(db, gatewayResponse([
      '配图插入点：',
      '- 图片：inline-b.png ｜ 位置：第2段之后 ｜ 说明：解释注意力机制',
      '沿用：wechat-green ｜ 理由：用户已选',
      '封面位：cover-a.png ｜ 说明：首图',
      '导读：三段看懂注意力。',
      '结尾互动语：评论区聊聊。',
      '- 标注：2 ｜ key',
      '- 标注：99 ｜ ok'
    ].join('\n'), true) as unknown as ModelGateway, makePromptRegistryStub())
    const result = await service.generate({ articleId: article.id, providerId: provider.id, model: 'mock', userThemeId: 'wechat-green' })
    expect(result.extractionMatched).toBe(true)
    expect(result.warnings).toEqual([])
    expect(result.assetOptions.map((asset) => asset.fileName).sort()).toEqual(['cover-a.png', 'inline-b.png'])
    expect(result.paragraphCount).toBe(3)
    expect(result.plan.insertions[0]).toMatchObject({ assetFileName: 'inline-b.png', anchor: 'after-paragraph', paragraph: 2 })
    expect(result.plan.recommendedThemeId).toBe('wechat-green')
    expect(result.plan.coverAssetFileName).toBe('cover-a.png')
    expect(result.suggestedAnnotations).toEqual({ articleVersionId: article.currentVersionId, items: [{ startLine: 4, kind: 'key' }] })
    expect(result.plan.annotations).toBeUndefined()
    expect(result.plan.leadIn).toBe('三段看懂注意力。')
  })

  it('extractBlock 未命中返回空方案（人工模式），不抛错', async () => {
    const { db, provider, article } = setup(ARTICLE)
    const service = new LayoutPlanService(db, gatewayResponse(undefined, false) as unknown as ModelGateway, makePromptRegistryStub())
    const result = await service.generate({ articleId: provider.id === '' ? '' : article.id, providerId: provider.id, model: 'mock' })
    expect(result.extractionMatched).toBe(false)
    expect(result.plan.insertions).toEqual([])
    expect(result.warnings[0]).toContain('人工模式')
  })

  it('方案随排版稿落库：HTML 含插图与导读，快照可复现当时的编排', () => {
    const { db, article } = setup(ARTICLE)
    const layouts = new ArticleLayoutService(db)
    const saved = layouts.create({
      articleId: article.id,
      platform: 'wechat',
      themeId: 'wechat-green',
      plan: {
        insertions: [{ assetFileName: 'inline-b.png', anchor: 'after-paragraph', paragraph: 2, note: '', alt: '信息图' }],
        leadIn: '导读钩子',
        closing: '互动语'
      }
    })
    expect(saved.html).toContain('moliu-asset://assets/inline-b.png')
    expect(saved.html).toContain('导读钩子')
    expect(saved.html).toContain('互动语')
    expect(saved.layoutConfigSnapshot?.plan?.leadIn).toBe('导读钩子')
    expect(saved.layoutConfigSnapshot?.themeId).toBe('wechat-green')
    // 文章源稿不被轻编排改写
    expect(db.getArticle(article.id)!.rawMarkdown).toBe(ARTICLE)
  })

  it('无方案的排版稿行为与现状一致（快照不含 plan 键）', () => {
    const { db, article } = setup(ARTICLE)
    const saved = new ArticleLayoutService(db).create({ articleId: article.id, platform: 'wechat', themeId: 'wechat-green' })
    expect(saved.html).not.toContain('moliu-asset')
    expect(saved.layoutConfigSnapshot?.plan).toBeUndefined()
  })

  it('逐段标注存入稿件快照，正文更新后必须重新确认', () => {
    const { db, article } = setup(ARTICLE)
    const service = new ArticleLayoutService(db)
    const plan: LayoutPlan = {
      insertions: [],
      annotations: { articleVersionId: article.currentVersionId, items: [{ startLine: 4, kind: 'ok' }] }
    }
    const saved = service.create({ articleId: article.id, platform: 'wechat', plan })
    expect(saved.html).toContain('结论')
    expect(saved.html).toContain('第二段讲注意力机制。')
    expect(db.getArticleLayout(saved.id)?.layoutConfigSnapshot?.plan?.annotations).toEqual(plan.annotations)
    expect(db.getArticle(article.id)?.rawMarkdown).toBe(ARTICLE)
    expect(() => service.create({ articleId: article.id, platform: 'wechat', plan: {
      insertions: [], annotations: { articleVersionId: article.currentVersionId, items: [{ startLine: 0, kind: 'key' }] }
    } })).toThrow('段落标注已失效')
    db.saveArticle({ ...article, source: 'manual', rawMarkdown: ARTICLE.replace('第二段讲注意力机制。', '改写后的第二段。') })
    expect(() => service.create({ articleId: article.id, platform: 'wechat', plan })).toThrow('正文已有新版本')
  })

  describe('快捷智能标注', () => {
    const kinds = ['lead', 'key', 'tip', 'warn', 'note', 'ok', 'hero'] as const
    const paras = ['开头。', '样本 **17** 人。', '试两遍。', '不要上传隐私。', '样本 **17** 人。', '结论。', '记住，也要验证。']
    const example = ['# 观察 AI', ...paras, '## 有明确语法的部分', '::: tip 现成提示\n\n第二行。\n:::',
      '> 一段引用', '- 清单一\n- 清单二', '| A | B |\n|---|---|\n| 13 | 8 |', '~~~js\nconst x = 123\n~~~',
      '![第一张图](moliu-asset://assets/inline-b.png)', '图注和行内图 ![乙](moliu-asset://assets/second.png)'].join('\n\n')
    const setupLabels = (markdown = example) => {
      const env = setup(markdown)
      const gateway = new ModelGateway(env.db, { read: () => 'mock' } as unknown as KeyStore)
      const service = new LayoutPlanService(env.db, gateway, makePromptRegistryStub())
      const layout = new ArticleLayoutService(env.db)
      const input = {
        articleId: env.article.id, expectedArticleVersionId: env.article.currentVersionId,
        providerId: env.provider.id, model: 'mock', semanticOnly: true
      }
      const base = {
        articleId: env.article.id, expectedArticleVersionId: env.article.currentVersionId,
        platform: 'wechat' as const, themeId: 'goose-paper'
      }
      return { ...env, service, layout, input, base }
    }

    const mockLabels = (respond: (rows: Array<{ id: string; text: string }>) => string, finishReason = 'stop') => {
      const fetch = vi.fn(async (_url: string, init: { body: string }) => {
        const { messages } = JSON.parse(init.body)
        expect(messages[0].content).toContain('段落分类员')
        expect(JSON.stringify(messages)).not.toContain('封面主视觉')
        const content = respond(JSON.parse(messages[1].content))
        return Response.json({ model: 'mock', choices: [{ finish_reason: finishReason, message: { content } }] })
      })
      vi.stubGlobal('fetch', fetch)
      return fetch
    }

    it('仅发普通段落，跨 7 类在真实预览和快照一致；不带出配图池或补写任何文本', async () => {
      const { db, layout, input, base, service } = setupLabels()
      const fetch = mockLabels(rows => {
        expect(rows.map(row => row.text)).toEqual(paras)
        expect(rows[4].id).not.toBe(rows[1].id)
        return rows.map((row, i) => row.id + ' ｜ ' + kinds[i]).join('\n')
      })
      const original = layout.create(base)
      expect(fetch).not.toHaveBeenCalled()
      const result = await service.generate(input)
      expect(result).toMatchObject({ semanticOnly: true, extractionMatched: true, warnings: [], assetOptions: [] })
      expect(result.plan).toEqual({ insertions: [] })
      const annotations = result.suggestedAnnotations!
      expect(annotations.items.map(x => x.kind)).toEqual(kinds)
      expect(annotations.items.every(x => x.anchor?.startsWith('P'))).toBe(true)
      const plan = { insertions: [], annotations }
      const preview = layout.previewArticle({ ...base, plan })
      const saved = layout.create({ ...base, plan })
      expect(preview.html).toBe(saved.html)
      expect(preview.plainText).toBe(original.plainText)
      expect(saved.html).toContain('inline-b.png')
      expect(saved.html.indexOf('inline-b.png')).toBeLessThan(saved.html.indexOf('second.png'))
      expect(saved.layoutConfigSnapshot?.structure?.blocks.filter(x => ['callout', 'lead', 'hero'].includes(x.kind)).map(x => x.role ?? x.kind))
        .toEqual([...kinds, 'tip'])
      expect(db.getArticleLayout(saved.id)?.layoutConfigSnapshot?.plan).toEqual(plan)
      const swapped = layout.create({ ...base, themeId: 'modern', plan })
      expect(swapped.plainText).toBe(original.plainText)
      expect(swapped.layoutConfigSnapshot?.plan).toEqual(plan)
      expect(layout.create(base).html).toBe(original.html)
      expect(db.getArticle(input.articleId)).toMatchObject({ currentVersionId: input.expectedArticleVersionId, rawMarkdown: example, versionCount: 1 })
      expect(fetch).toHaveBeenCalledTimes(1)
    })

    it('明确标记、跨行组件、嵌套清单、纯代码不标；相邻正文不需要空行', () => {
      const md = '开头\r\n::: warn 风险\r\n\r\n~~~text\r\n:::\r\n~~~\r\n\r\n仍在卡内\r\n:::\r\n紧随其后\r\n\r\n[[toc]]\r\n\r\n- 第一点\r\n  - 子项\r\n\r\n' + '\u0060x\u0060'
      const rows = semanticCandidates(md, 'v')
      expect(rows.map(row => row.text)).toEqual(['开头', '紧随其后'])
      expect(semanticCandidates(md, 'v', [0])).toEqual([rows[1]])
    })

    it('混杂回复只取当前稿完整、不冲突的类型；越界、假定位码、改写、HTML 等均不能生效', async () => {
      const { input, service, base, layout } = setupLabels()
      mockLabels(rows => [
        rows[0].id + ' | lead', rows[1].id + ' | unsupported', rows[2].id + ' | warn', rows[2].id + ' | key',
        rows[3].id + ' | note', 'P999-000000000000 | hero', 'P3-000000000000 | warn',
        rows[4].id + ' | key | 改写', '导读：伪造的开头', '结尾互动语：伪造的结尾',
        '<style>p { color: red }</style>', '<img src="bad">', 'P'
      ].join('\n'), 'length')
      const result = await service.generate(input)
      expect(result.suggestedAnnotations?.items.map(x => x.kind)).toEqual(['lead', 'note'])
      expect(result.warnings.join('')).toContain('截断')
      expect(generationOutcome(result, false).status).toBe('partial')
      expect(result.plan).toEqual({ insertions: [] })
      const doc = layout.create({ ...base, plan: { insertions: [], annotations: result.suggestedAnnotations } })
      expect(doc.plainText).toBe(layout.previewArticle(base).plainText)
      expect(doc.html).not.toMatch(/伪造的|改写|src="bad"/)
    })

    it('全无效、明确不需要、未剩正文三种情况均保留原预览；最后一种不请求模型', async () => {
      const { service, input, layout, base, db } = setupLabels(ARTICLE)
      const saved = layout.create(base)
      const fetch = mockLabels(() => '未知\nP0-999988887777 | warning')
      const result = await service.generate(input)
      expect(result.extractionMatched).toBe(false)
      expect(result.suggestedAnnotations).toBeUndefined()
      expect(generationOutcome(result, false).status).toBe('failed')
      expect(fetch).toHaveBeenCalledTimes(1)
      const skip = mockLabels(() => '无')
      expect(await service.generate(input)).toMatchObject({ extractionMatched: true, warnings: [] })
      expect(await service.generate({ ...input, excludeStartLines: [2, 4, 6] })).toMatchObject({ paragraphCount: 0 })
      expect(skip).toHaveBeenCalledTimes(1)
      expect(db.listArticleLayouts(input.articleId).map(x => x.id)).toEqual([saved.id])
      expect(layout.previewArticle(base).html).toBe(saved.html)
    })

    it('手动类型、单条移除优先；再请求只发未处理的剩余段落', async () => {
      const { input, service, layout, base, db } = setupLabels(ARTICLE)
      const current = editLayoutAnnotations({
        articleVersionId: input.expectedArticleVersionId, items: [{ startLine: 2, kind: 'key' }, { startLine: 4, kind: 'tip' }]
      }, [{ startLine: 2, kind: 'hero' }])
      expect(current.ignoredStartLines).toEqual([4])
      mockLabels(rows => {
        expect(rows.map(x => x.text)).toEqual(['第三段收尾。'])
        return rows[0].id + ' | ok'
      })
      const labels = await service.generate({ ...input, excludeStartLines: [2, 4] })
      const suggestions = labels.suggestedAnnotations!
      suggestions.items.push({ startLine: 2, kind: 'key' }, { startLine: 4, kind: 'tip' })
      const updated = mergeLayoutSuggestions(input.expectedArticleVersionId, current, suggestions)
      expect(updated.items.map(x => x.kind)).toEqual(['hero', 'ok'])
      const saved = layout.create({ ...base, plan: { insertions: [], annotations: updated } })
      expect(db.getArticleLayout(saved.id)?.layoutConfigSnapshot?.plan?.annotations?.ignoredStartLines).toEqual([4])
      expect(() => mergeLayoutSuggestions('other', undefined, updated)).toThrow('新版本')
      const full = { ...current, items: Array.from({ length: 50 }, (_, i) => ({ kind: 'key' as const, startLine: 100 + i })) }
      expect(mergeLayoutSuggestions(input.expectedArticleVersionId, full, suggestions).items).toEqual(full.items)
    })

    it('版本必传；禁止跨平台、隐式多轮和过期请求；处理中换稿后不交还旧建议', async () => {
      const { input, article, service, db } = setupLabels()
      const fetch = mockLabels(rows => {
        db.saveArticle({ ...article, source: 'manual', rawMarkdown: example + '已改稿' })
        return rows[0].id + ' | lead'
      })
      await expect(service.generate({ ...input, expectedArticleVersionId: undefined })).rejects.toThrow('已保存')
      await expect(service.generate({ ...input, expectedArticleVersionId: 'stale' })).rejects.toThrow('新版本')
      await expect(service.generate({ ...input, platform: 'web' })).rejects.toThrow('公众号')
      await expect(service.generate({ ...input, useSkill: true })).rejects.toThrow('额外')
      expect(fetch).not.toHaveBeenCalled()
      await expect(service.generate(input)).rejects.toThrow('新版本')
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(db.listArticleLayouts(input.articleId)).toHaveLength(0)
    })

    it('保存时再次核对类型、版本、原文、行号；相同文本换位置也不可错套', async () => {
      const { input, service, layout, base } = setupLabels()
      mockLabels(rows => rows[1].id + ' | key')
      const annotations = (await service.generate(input)).suggestedAnnotations!
      const plan = { insertions: [], annotations }
      expect(() => applyLayoutPlan(example.replace('17', '16'), plan)).toThrow('原文')
      expect(() => applyLayoutPlan(example, { ...plan, annotations: { ...annotations, articleVersionId: 'new' } })).toThrow('原文')
      const item = annotations.items[0]
      expect(() => layout.create({ ...base, plan: { ...plan, annotations: { ...annotations, items: [{ ...item, startLine: 10 }] } } })).toThrow('位置')
      expect(() => applyLayoutPlan(example, { ...plan, annotations: { ...annotations, items: [{ ...item, kind: 'bad' as 'key' }] } })).toThrow('已失效')
      expect(() => layout.previewArticle({ ...base, plan: { ...plan, annotations: { ...annotations, articleVersionId: 'past' } } })).toThrow('新版本')
    })

    it('单次超时不重扣、不改已保存排版；模型解绑后基础预览仍可用', async () => {
      const { db, service, layout, base, input } = setupLabels()
      const saved = layout.create(base)
      const timeout = new AbortController()
      const clock = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal)
      try {
        const fetch = vi.fn(async () => {
          timeout.abort()
          throw new Error('deadline')
        })
        vi.stubGlobal('fetch', fetch)
        await expect(service.generate(input)).rejects.toThrow('超时')
        db.updatePrompt('layout.plan', '排版', '', null)
        await expect(service.generate(input)).rejects.toThrow('绑定')
        expect(fetch).toHaveBeenCalledTimes(1)
        expect(layout.previewArticle(base).html).toBe(saved.html)
        expect(db.listArticleLayouts(input.articleId)).toHaveLength(1)
      } finally { clock.mockRestore() }
    })

    it('高级编排同样识别七种类型，仍需要用户确认后载入', async () => {
      const { db, input } = setupLabels()
      const advanced = new LayoutPlanService(db, gatewayResponse(kinds.map((kind, index) =>
        '- 标注：' + (index + 1) + ' ｜ ' + kind).join('\n'), true) as unknown as ModelGateway, makePromptRegistryStub())
      const result = await advanced.generate({ ...input, semanticOnly: false })
      expect(result.suggestedAnnotations?.items.map(item => item.kind)).toEqual(kinds)
      expect(result.plan.annotations).toBeUndefined()
    })
  })
})

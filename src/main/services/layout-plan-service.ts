import type {
  GenerateLayoutPlanInput,
  GenerateLayoutPlanResult,
  LayoutParagraphAnnotation,
  SkillRoundTrace,
  StreamEvent
} from '../../shared/contracts.js'
import { escapeXml, serializeAccountXml } from '../../shared/domain.js'
import { articleBlocks } from '../../shared/visual-studio.js'
import type { AppDatabase } from '../database.js'
import type { ModelGateway } from '../gateway/model-gateway.js'
import type { PromptRegistry } from '../gateway/prompt-registry.js'
import type { UnifiedRequest } from '../gateway/types.js'
import { applyLayoutPlan, extractArticleTitle, renderLayoutMarkdown } from './article-layout-service.js'
import { listLayoutThemes } from './layout-themes.js'
import { parseLayoutPlan } from './layout-plan-parser.js'
import { validateWechatLayout } from './layout-validator.js'
import { contextBudget, modelOutputTokens } from './material-context.js'
import { runControlledSkillLoop } from './skill-runner.js'
import { isAnnotationKind, layoutParagraphs } from '../../shared/layout-annotations.js'
import { SEMANTIC_LAYOUT_PROMPT, semanticCandidates, semanticResult } from './layout-semantics.js'
import { boundLayoutModel } from '../../shared/model-options.js'

/**
 * 排版 AI（轻编排，PRD-排版AI §4.1）：根据成稿与配图资产产出 `<排版方案>`——
 * 配图插入点 + 推荐模板 + 封面位 + 导读/结尾互动语。
 * 渲染本身仍是确定性的 markdown-it + juice；本服务只负责「往哪插、加什么轻文案」的决策。
 */
export class LayoutPlanService {
  constructor(
    private readonly database: AppDatabase,
    private readonly gateway: ModelGateway,
    private readonly prompts: PromptRegistry
  ) {}

  async generate(input: GenerateLayoutPlanInput, onStream?: (event: StreamEvent) => void, signal?: AbortSignal): Promise<GenerateLayoutPlanResult> {
    const article = this.database.getArticle(input.articleId)
    if (!article) throw new Error('文章不存在')
    const platform = input.platform ?? 'wechat'
    // 首轮、额外修正和返回结果均采用同一版成稿和同一模型。旧页面不能触发隐式转单。
    const versionId = input.expectedArticleVersionId ?? article.currentVersionId
    const assertCurrent = (): void => {
      this.database.workflow.assertCurrentSavedVersion(input.articleId, versionId)
      const binding = this.database.getPromptModelBinding('layout.plan')
      if (!binding || binding.providerId !== input.providerId || binding.modelId !== input.model) {
        throw new Error('排版模型未绑定或绑定已变更，请在「提示词 → 排版方案」确认后重试')
      }
      const provider = this.database.getProvider(binding.providerId)
      if (!provider || !boundLayoutModel([provider], binding)) {
        throw new Error('已绑定的排版模型不可用，请在「提示词 → 排版方案」重新选择')
      }
    }
    if (input.semanticOnly && (!input.expectedArticleVersionId || platform !== 'wechat' || input.useSkill)) {
      throw new Error('智能段落标注仅支持当前已保存的公众号正文，不执行额外修正轮次')
    }
    assertCurrent()

    if (input.semanticOnly) {
      const candidates = semanticCandidates(article.rawMarkdown, versionId, input.excludeStartLines)
      if (!candidates.length) return semanticResult(versionId, candidates, '无')
      const content = JSON.stringify(candidates.map(({ id, text }) => ({ id, text })))
      contextBudget(this.database, input.providerId, input.model, SEMANTIC_LAYOUT_PROMPT + content, 1500)
      const timeout = AbortSignal.timeout(45_000)
      const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
      onStream?.({ phase: 'start', index: 0, total: 1 })
      // 只请求一次。超时、取消和版本失效应在任务台账中如实失败；前端保留已生成的基础预览。
      const response = await this.gateway.chat({
        providerId: input.providerId, model: input.model, temperature: 0.1, jsonMode: false,
        maxTokens: modelOutputTokens(this.database, input.providerId, input.model, 1500),
        messages: [{ role: 'system', content: SEMANTIC_LAYOUT_PROMPT }, { role: 'user', content }],
        signal: requestSignal
      }, { signal: requestSignal, singleAttempt: true, beforeSend: assertCurrent }).catch(error => {
        if (timeout.aborted && !signal?.aborted) throw new Error('智能标注超时')
        throw error
      })
      requestSignal.throwIfAborted()
      assertCurrent()
      const result = semanticResult(versionId, candidates, response.content, /^(length|max_tokens)$/i.test(response.finishReason ?? ''))
      onStream?.({ phase: 'complete', index: 0, total: 1 })
      return result
    }

    const account = article.accountId ? this.database.getAccount(article.accountId) : null
    const themes = listLayoutThemes().map((theme) => ({ id: theme.id, name: theme.name }))

    // 候选图片池：本文章全部视觉包的已生成/导入资产，去掉已写进正文的那部分
    const assetOptions = this.collectAssetOptions(article.id, article.rawMarkdown)
    const paragraphCount = articleBlocks(extractArticleTitle(article.rawMarkdown).body).length
    if (!paragraphCount) throw new Error('正文为空，无法生成排版方案')

    const assetLines = assetOptions.length
      ? assetOptions.map((asset) => `文件名：${asset.fileName} ｜ 类型：${asset.kind === 'cover' ? '封面' : '正文图'} ｜ 说明：${asset.alt}`).join('\n')
      : '（无可用图片资产）'
    const themeLines = themes.map((theme) => `${theme.id}（${theme.name}）`).join('、')
    const paragraphs = layoutParagraphs(article.rawMarkdown)

    const systemPrompt = this.prompts.render('layout.plan')
    const userContent = [
      `<目标平台>${platform === 'web' ? '通用网页' : '微信公众号'}</目标平台>`,
      `<成稿>\n${escapeXml(article.rawMarkdown)}\n</成稿>`,
      `<可标注段落>\n${paragraphs.map((item, index) => `${index + 1}. ${escapeXml(item.text.slice(0, 100))}`).join('\n')}\n</可标注段落>`,
      `<配图资产>\n${assetLines}\n</配图资产>`,
      account ? `<账号定位>\n${escapeXml(serializeAccountXml(account.fields, account.redlines, { memories: account.memories, memoryLimit: 5 }))}\n</账号定位>` : '',
      `<可用模板>\n${themeLines}\n</可用模板>`,
      input.userThemeId ? `<用户已选模板>\n${input.userThemeId}\n</用户已选模板>` : ''
    ].filter(Boolean).join('\n\n')

    contextBudget(this.database, input.providerId, input.model, systemPrompt + userContent, 6000)
    const request: UnifiedRequest = {
      providerId: input.providerId,
      model: input.model,
      temperature: 0.4,
      maxTokens: modelOutputTokens(this.database, input.providerId, input.model, 6000),
      jsonMode: false,
      signal,
      extractBlock: { tag: '排版方案', occurrence: 'last' },
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userContent }
      ]
    }
    onStream?.({ phase: 'start', index: 0, total: 1 })
    const chatOptions = { signal, singleAttempt: true, beforeSend: assertCurrent }
    const response = await this.gateway.chat(request, chatOptions)
    assertCurrent()
    const raw = typeof response.extracted === 'string' ? response.extracted : Array.isArray(response.extracted) ? response.extracted.join('\n') : response.content
    if (!response.extractionMatched) {
      // 模型没按约定输出 <排版方案>：返回空方案走人工模式，不阻断排版本身
      onStream?.({ phase: 'complete', index: 0, total: 1 })
      return { plan: { insertions: [] }, extractionMatched: false, warnings: ['模型未按约定输出 <排版方案> 区块，已保留人工模式'], paragraphCount, assetOptions }
    }
    // 将每轮建议的原文与解析结果一起交给择优器，不能从首轮或未被采纳的尾轮再抽取标注。
    const candidate = (source: string) => ({
      ...parseLayoutPlan(source, { knownAssets: assetOptions, knownThemeIds: themes, paragraphCount }),
      source
    })
    let accepted = candidate(raw)
    let skillTrace: SkillRoundTrace[] | undefined

    // 排版多轮自检自修 Skill：确定性渲染 → 微信合规校验 + 方案告警诊断 → 有问题自动修正并复检（最多 2 轮）
    if (input.useSkill) {
      const accountLayout = article.accountId ? this.database.getAccountLayoutDefault(article.accountId, platform) : null
      const themeId = input.userThemeId ?? accountLayout?.themeId
      const loop = await runControlledSkillLoop({
        initial: accepted,
        maxRounds: 2,
        signal,
        initialPhase: '初版编排',
        initialSummary: `已生成初版排版方案（${accepted.plan.insertions.length} 个插图点，当前主题：${themeId ?? '默认'}）`,
        evaluate: async (current) => {
          const composed = applyLayoutPlan(article.rawMarkdown, current.plan)
          const rendered = renderLayoutMarkdown(composed, platform, themeId, accountLayout?.customCss, accountLayout?.styleConfig)
          const violations = platform === 'wechat' ? validateWechatLayout({ html: rendered.html, title: rendered.title }) : []
          const errorViolations = violations.filter((item) => item.level === 'error')
          const issueLines = [
            ...current.warnings.map((w) => `方案解析告警：${w}`),
            ...errorViolations.map((v) => `微信合规错误：${v.message}`)
          ]
          return {
            issueCount: issueLines.length,
            feedback: issueLines.join('\n'),
            summary: issueLines.length
              ? `实测发现 ${issueLines.length} 处排版/合规问题（告警 ${current.warnings.length} + 合规错误 ${errorViolations.length}）`
              : platform === 'wechat' ? '排版方案与微信格式检查通过' : '网页排版方案检查通过'
          }
        },
        refine: async (_current, evaluation) => {
          assertCurrent()
          const fixResponse = await this.gateway.chat({
            providerId: input.providerId,
            model: input.model,
            temperature: 0.25,
            maxTokens: modelOutputTokens(this.database, input.providerId, input.model, 6000),
            jsonMode: false,
            signal,
            extractBlock: { tag: '排版方案', occurrence: 'last' },
            messages: [
              { role: 'system', content: systemPrompt },
              {
                role: 'user',
                content: [
                  userContent,
                  `<排版实测诊断>\n${escapeXml(evaluation.feedback)}\n</排版实测诊断>`,
                  '<修正要求>请严格根据上述诊断修复所有图片文件名、锚点越界或模板/合规问题，重新输出完整的 <排版方案> XML 块。</修正要求>'
                ].join('\n\n')
              }
            ]
          }, chatOptions)
          const nextRaw = typeof fixResponse.extracted === 'string'
            ? fixResponse.extracted
            : Array.isArray(fixResponse.extracted)
              ? fixResponse.extracted.join('\n')
              : fixResponse.content
          if (!fixResponse.extractionMatched) throw new Error('修正轮未输出 <排版方案> 区块')
          return candidate(nextRaw)
        }
      })
      assertCurrent()
      accepted = loop.value
      skillTrace = loop.trace
    }

    onStream?.({ phase: 'complete', index: 0, total: 1 })
    const suggestions = new Map<number, LayoutParagraphAnnotation['kind']>()
    for (const match of accepted.source.matchAll(/^\s*-?\s*标注[：:]\s*(\d+)\s*[｜|]\s*([a-z]+)\s*$/gm)) {
      const paragraph = paragraphs[Number(match[1]) - 1]
      if (paragraph?.semantic && isAnnotationKind(match[2]) && suggestions.size < 12) suggestions.set(paragraph.startLine, match[2])
    }
    const suggestedAnnotations = platform === 'wechat' && suggestions.size ? {
      articleVersionId: article.currentVersionId,
      items: [...suggestions].map(([startLine, kind]) => ({ startLine, kind }))
    } : undefined
    return { plan: accepted.plan, extractionMatched: true, warnings: accepted.warnings, paragraphCount, assetOptions, skillTrace, suggestedAnnotations }
  }

  /** 收集文章可用图片资产：正文图优先，封面单独标注；已在正文 Markdown 里的不再重复推荐 */
  private collectAssetOptions(articleId: string, rawMarkdown: string): GenerateLayoutPlanResult['assetOptions'] {
    const options: GenerateLayoutPlanResult['assetOptions'] = []
    const seen = new Set<string>()
    for (const pack of this.database.listVisualPacks(articleId)) {
      for (const asset of this.database.listVisualAssets(pack.id)) {
        if (asset.kind === 'release' || seen.has(asset.fileName)) continue
        if (rawMarkdown.includes(asset.fileName)) continue
        seen.add(asset.fileName)
        const alt = asset.kind === 'cover' ? pack.cover.overlayText || pack.cover.prompt : pack.inlineImages[asset.slot]?.alt || asset.prompt
        options.push({ fileName: asset.fileName, kind: asset.kind, alt: alt.slice(0, 60) })
      }
    }
    return options
  }
}

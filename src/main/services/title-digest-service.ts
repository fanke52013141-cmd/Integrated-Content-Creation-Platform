import MarkdownIt from 'markdown-it'
import { installLayoutComponents } from './layout-components.js'
import type {
  Article,
  GenerateTitlesDigestInput,
  GenerateTitlesDigestResult,
  TitleCandidate
} from '../../shared/contracts.js'
import { candidateBaselineIssue } from '../../shared/review-revision.js'
import { escapeXml, serializeAccountXml } from '../../shared/domain.js'
import type { AppDatabase } from '../database.js'
import type { ModelGateway } from '../gateway/model-gateway.js'
import type { PromptRegistry } from '../gateway/prompt-registry.js'
import { GatewayError } from '../gateway/types.js'
import { contextBudget, modelOutputTokens } from './material-context.js'

// 与正式排版一样，只认最外层的第一块 H1。不能把代码块里的 # 注释或引用中的标题当正文标题。
const titleParser = new MarkdownIt()
installLayoutComponents(titleParser)
export function replaceArticleHeadline(markdown: string, title: string): string {
  if (!title.trim() || /[\r\n]/.test(title)) throw new Error('请填写单行正文标题')
  const range = titleParser.parse(markdown, {}).find(token =>
    token.type === 'heading_open' && token.level === 0 && token.tag === 'h1')?.map
  const lineBreak = markdown.match(/\r\n?|\n/)?.[0] ?? '\n'
  const headline = '# ' + title.trim().replace(/([\\`*_\[\]~<>&#])/g, '\\$1')
  if (!range) return headline + lineBreak + lineBreak + markdown
  const lines = markdown.split(/\r\n?|\n/)
  lines.splice(range[0], range[1] - range[0], headline)
  return lines.join(lineBreak)
}

/**
 * 标题工坊与公众号摘要生成服务（单轮高质量 system content）。
 * 支持消费未保存的编辑器草稿（baseMarkdown），确保用户改完正文即可即时出标题和摘要。
 */
export class TitleDigestService {
  constructor(
    private readonly database: AppDatabase,
    private readonly gateway: ModelGateway,
    private readonly prompts: PromptRegistry
  ) {}

  async generate(input: GenerateTitlesDigestInput, signal?: AbortSignal): Promise<GenerateTitlesDigestResult> {
    const article = this.database.getArticle(input.articleId)
    if (!article) throw new Error('文章不存在')
    const markdown = (input.baseMarkdown?.trim() || article.rawMarkdown).trim()
    if (!markdown) throw new Error('文章正文为空，无法生成标题与摘要')

    const account = article.accountId ? this.database.getAccount(article.accountId) : null
    const accountXml = account
      ? serializeAccountXml(account.fields, account.redlines, { memories: account.memories, memoryLimit: 6 })
      : '<账号定位>通用创作</账号定位>'
    const systemPrompt = this.prompts.render('article.titles-digest')
    const budget = contextBudget(this.database, input.providerId, input.model, systemPrompt + accountXml, 1800)
    const clippedBody = markdown.length > budget ? `${markdown.slice(0, budget)}\n\n（后文因长度限制略）` : markdown

    const response = await this.gateway.chat({
      providerId: input.providerId,
      model: input.model,
      temperature: 0.75,
      // 推理型模型（如 GLM-5.3-flash）会消耗思考 token，预留 6000 输出上限防止正文被截断
      maxTokens: modelOutputTokens(this.database, input.providerId, input.model, 6000),
      jsonMode: true,
      signal,
      messages: [
        { role: 'system', content: systemPrompt },
        {
          role: 'user',
          content: [accountXml, `<文章正文>\n${escapeXml(clippedBody)}\n</文章正文>`].join('\n\n')
        }
      ]
    }, { signal })

    const parsed = parseTitlesDigestJson(response.content)
    return {
      ...parsed,
      providerId: response.providerId,
      model: response.model,
      latencyMs: response.latencyMs
    }
  }
  /**
   * 把选中的标题写回正文一级标题并保存新版本（沿用 expectedVersionId 的乐观并发），
   * 同时把摘要同步到发布表单（保留表单其它字段）。标题与摘要都可单独提供。
   */
  applyTitleAndDigest(input: { articleId: string; title?: string; digest?: string; expectedVersionId: string }, literalTitle = false): { article: Article; digestSaved: boolean } {
    const title = literalTitle ? input.title?.trim() : (input.title ?? '').replace(/^#+\s*/, '').trim()
    const digest = (input.digest ?? '').trim().slice(0, 120)
    if (!title && !digest) throw new Error('标题与摘要都为空，没有需要应用的内容')
    this.database.workflow.assertSaved(input.articleId)
    const article = this.database.getArticle(input.articleId)
    if (!article) throw new Error('文章不存在')
    return this.database.atomic(() => {
      let saved = article
      if (title) {
        const next = replaceArticleHeadline(article.rawMarkdown, title)
        const local = this.database.workflow.getDraft(article.id)
        saved = this.database.saveArticle({ ...article, rawMarkdown: next, source: 'manual', instruction: `应用标题「${title}」`, expectedVersionId: input.expectedVersionId, draftRevision: local?.revision })
        const form = this.database.workflow.getForm(article.id)
        if (form?.publishTitle?.trim() === title) {
          this.database.workflow.saveForm({ ...form, publishTitleVersionId: saved.currentVersionId })
        }
      } else if (article.currentVersionId !== input.expectedVersionId) {
        throw new Error('文章已有新版本，请刷新后再应用摘要')
      }
      if (digest) {
        const existing = this.database.workflow.getForm(article.id)
        this.database.workflow.saveForm({
          ...existing,
          articleId: article.id,
          layoutId: existing?.layoutId ?? '',
          appId: existing?.appId ?? '',
          coverAssetId: existing?.coverAssetId ?? '',
          thumbMediaId: existing?.thumbMediaId ?? '',
          author: existing?.author ?? '',
          digest, digestSource: 'manual', digestVersionId: saved.currentVersionId,
          contentSourceUrl: existing?.contentSourceUrl ?? ''
        })
      }
      return { article: saved, digestSaved: Boolean(digest) }
    })
  }

  /** 采纳备选稿：校验归属与版本后合并为原文章的新版本，复制证据并标记候选已采纳 */
  adoptCandidate(input: { articleId: string; candidateId: string; expectedVersionId: string; expectedCandidateVersionId: string }): Article {
    return this.database.atomic(() => {
      const original = this.database.getArticle(input.articleId)
      const candidate = this.database.getArticle(input.candidateId)
      if (!original || !candidate) throw new Error('原文章或候选已删除')
      if (original.currentVersionId !== input.expectedVersionId) throw new Error('原文章已有新版本，请重新比较后再决定如何修改')
      if (candidate.currentVersionId !== input.expectedCandidateVersionId) throw new Error('候选已有新版本，请重新比较后采纳')
      const issue = candidateBaselineIssue(original, candidate)
      if (issue) throw new Error(issue)
      this.database.workflow.assertSaved(original.id)
      this.database.workflow.assertSaved(candidate.id)
      if (original.rawMarkdown === candidate.rawMarkdown) throw new Error('备选稿与原文章相同，无需采纳')
      // A draft that was typed and then reverted is identical to V1; consume it now so it
      // cannot surface as a spurious conflict against the newly adopted V2.
      const draftRevision = this.database.workflow.getDraft(original.id)?.revision
      const result = this.database.saveArticle({ ...original, rawMarkdown: candidate.rawMarkdown, providerId: candidate.providerId, model: candidate.model, source: 'revise', instruction: `采纳备选稿 ${candidate.id}`, expectedVersionId: input.expectedVersionId, draftRevision })
      const evidence = this.database.workflow.getEvidence(candidate.currentVersionId)
      if (evidence) this.database.workflow.saveEvidence(result.currentVersionId, evidence)
      this.database.workflow.adoptReviewCandidate(candidate.id)
      return result
    })
  }
}

export function parseTitlesDigestJson(content: string): { titles: TitleCandidate[]; digest: string } {
  const candidates = [
    content.trim(),
    content.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1]?.trim(),
    extractJsonObject(content)
  ].filter((value): value is string => Boolean(value))

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue
      const record = parsed as Record<string, unknown>
      const rawTitles = Array.isArray(record.titles) ? record.titles : []
      const titles: TitleCandidate[] = []
      const seen = new Set<string>()
      for (const item of rawTitles) {
        if (typeof item === 'string') {
          const text = cleanTitle(item)
          if (text && !seen.has(text)) {
            seen.add(text)
            titles.push({ text, style: '候选', reason: '' })
          }
          continue
        }
        if (!item || typeof item !== 'object') continue
        const entry = item as Record<string, unknown>
        const text = cleanTitle(String(entry.text ?? entry.title ?? ''))
        if (!text || seen.has(text)) continue
        seen.add(text)
        titles.push({
          text,
          style: String(entry.style ?? '候选').trim().slice(0, 20) || '候选',
          reason: String(entry.reason ?? '').trim().slice(0, 120)
        })
      }
      const digest = String(record.digest ?? '').replace(/\s+/g, ' ').trim().slice(0, 120)
      if (titles.length || digest) {
        return { titles: titles.slice(0, 10), digest }
      }
    } catch {
      // Try next extraction strategy.
    }
  }
  throw new GatewayError('ParseError', '模型未返回可识别的标题与摘要 JSON，请重试或更换模型')
}

function cleanTitle(raw: string): string {
  return raw.replace(/^#+\s*/, '').replace(/^["'“”《》]+|["'“”《》]+$/g, '').replace(/\s+/g, ' ').trim().slice(0, 64)
}

function extractJsonObject(content: string): string | undefined {
  const start = content.indexOf('{')
  const end = content.lastIndexOf('}')
  return start >= 0 && end > start ? content.slice(start, end + 1) : undefined
}

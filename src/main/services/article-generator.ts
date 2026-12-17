import { WRITING_SKILLS_SETTING } from '../repositories/settings-catalog.js'
import { frameworkIssue, writingOutline } from '../../shared/editorial-context.js'
import { currentGenerationId } from './task-runner.js'
import { buildMaterialContext, contextBudget, modelOutputTokens } from './material-context.js'
import { escapeXml, serializeAccountXml } from '../../shared/domain.js'
import type {
  Article,
  GenerateArticlesInput,
  GenerateArticlesResult,
  Material,
  ReviseArticleInput,
  ReviseArticleResult,
  ReviseSelectionInput,
  ReviseSelectionResult,
  CreationRequest,
  CreationResult,
  SaveArticleInput,
  StreamEvent
} from '../../shared/contracts.js'
import type { AppDatabase } from '../database.js'
import type { ModelGateway } from '../gateway/model-gateway.js'
import { callModelWithFallback } from '../gateway/stream-helper.js'
import type { UnifiedRequest } from '../gateway/types.js'
import type { PromptRegistry } from '../gateway/prompt-registry.js'
import { GatewayError } from '../gateway/types.js'
import { contentCompletion, completionMessage } from './content-completion.js'
import { polishMarkdown } from './article-polisher.js'

// 在运行期拼入事实约束，避免已自定义的提示词、历史重试快照或写作 Skill 绕过这个要求。
const EVIDENCE_RULES = [
  '事实边界（优先于其他写作要求）：账号定位、样文和大纲是风格与计划，不证明实际做过测试或采访。',
  '只有素材明确记录已执行的过程和结果，才可以把它写成已发生的实验、走访、采访或亲测。来源是别人时明确归属，不得冒称作者亲历。',
  '没有这类证据时，把方案写成待验证步骤或用「假设／示例」明示是虚构情境；不要写「我跑了一遍」「本文是实测」或编造结果。',
  '改稿可以保留原稿明确归属的陈述，不得把假设、他人经验、拟议计划升级为作者已经做过的事。'
].join('\n')

export const UNSUPPORTED_EXPERIENCE_NOTICE =
  '待核实亲历或实测：草稿中有疑似亲测、走访或采访的表述，本次没有可用素材片段。请补充依据，或改为明确的假设／示例。'

function withEvidenceRules(prompt: string): string {
  return prompt.startsWith(EVIDENCE_RULES) ? prompt : EVIDENCE_RULES + '\n\n' + prompt
}

/** 只做窄范围提醒，不是事实判定，也不把有素材等同于已核验。 */
export function hasExperienceClaim(markdown: string): boolean {
  const body = markdown
    .replace(/^ {0,3}(`{3}|~{3})[^\n]*\n[\s\S]*?^ {0,3}\1[ \t]*$/gm, '')
    .replace(/^[ \t]*>.*$/gm, '')
    .replace(/`[^`\n]*`|“[^”\n]*”|「[^」\n]*」|"[^"\n]*"/gu, '')
  return body.split(/[。！？!?；;\n]+/u).some(sentence => {
    const text = sentence.trim().replace(/^(?:[-*#]+\s*)+/u, '')
    if (/^(?:假设|示例|例如，?假设|反例|如果|不要|并未|不是|未做|本文不|引自|引用)/u.test(text)) return false
    if (/(?:这|本文|下文)(?:里)?(?:是|来自|源自)(?:一次|单篇|一项|我的|我们的一次)?(?:实测|亲测|实地走访)/u.test(text)) return true
    const claim = text.match(/我(?:们)?([^我]{0,36}?)(?:亲测|实测|实地走访|跑(?:了|完).{0,8}?(?:遍|轮|次)|采访了|测试了|做了.{0,8}?测试)/u)
    return !!claim && !/(?:没|未|不曾|并非|计划|准备|打算|下次|可以|将要|将会|想要|建议|假设|如果)/u.test(claim[1])
  })
}

interface PreparedArticleRequest {
  reviewTaskId?: string
  maxTokens?: number
  input: GenerateArticlesInput | ReviseArticleInput
  article?: Article
  save: SaveArticleInput
  evidence?: import('../../shared/contracts.js').MaterialContext
  references?: Array<Omit<import('../../shared/contracts.js').CreateArtifactReferenceInput, 'targetId'>>
  messages: UnifiedRequest['messages']
}

export class ArticleGenerator {
  constructor(
    private readonly database: AppDatabase,
    private readonly gateway: ModelGateway,
    private readonly prompts: PromptRegistry
  ) {}

  async generate(input: GenerateArticlesInput, onStream?: (event: StreamEvent) => void, signal?: AbortSignal): Promise<GenerateArticlesResult> {
    const framework = input.frameworkId ? this.database.getFramework(input.frameworkId) : null
    if (input.frameworkId && !framework) throw new Error('所选内容框架不存在')
    const issue = framework && frameworkIssue(framework.sections)
    if (issue) throw new Error(issue)
    const manualOutline = input.manualOutline?.trim() ?? ''
    if (!framework && !manualOutline) throw new Error('请选择内容框架，或粘贴一个手动框架')
    const selection = input.accountSelection
    const accountId = selection?.mode === 'none' ? undefined : selection?.mode === 'specific' ? selection.accountId : input.accountId ?? framework?.accountId
    const account = this.resolveAccount(accountId)
    const materials = this.resolveMaterials(input.materialIds)
    const outline = writingOutline(framework?.rawXml, manualOutline)
    const total = input.count
    const accountXml = account
      ? serializeAccountXml(account.fields, account.redlines, {
          memories: account.memories,
          samples: account.styleSamples
        })
      : ''
    const skills = this.database.settings.read(WRITING_SKILLS_SETTING)
    const systemPrompt = [withEvidenceRules(this.prompts.render('article.generate')), ...skills.map(skill =>
      `<写作Skill 名称="${escapeXml(skill.name)}">
${escapeXml(skill.content)}
</写作Skill>`
    )].join('\n\n')
    const baseText = systemPrompt + accountXml + outline
    const evidence = buildMaterialContext(this.database, materials, outline, contextBudget(this.database, input.providerId, input.model, baseText))
    const requestId = this.database.workflow.createRequest('generate', {
      maxTokens: modelOutputTokens(this.database, input.providerId, input.model, 16_000), evidence, references: this.referenceSnapshot(framework, account, materials),
      input, save: { frameworkId: framework?.id, accountId: account?.id, materialIds: materials.map(item => item.id), manualOutline, status: 'draft', source: 'generate', rawMarkdown: '' },
      messages: [{ role: 'system', content: systemPrompt }, { role: 'user', content: [accountXml || '<账号定位>未选择</账号定位>', outline, evidence.text].join('\n\n') }]
    } satisfies PreparedArticleRequest, '按框架写作', total, undefined, currentGenerationId('articles'))
    const work = Array.from({ length: total }, (_, index) => this.executePrepared(requestId, index + 1, total, onStream, signal))
    return { ...await collect(work), requestId }
  }

  async revise(input: ReviseArticleInput, onStream?: (event: StreamEvent) => void, signal?: AbortSignal, reviewTaskId?: string): Promise<ReviseArticleResult> {
    const article = this.database.getArticle(input.articleId)
    if (!article) throw new Error('待修改成稿不存在')
    if (input.expectedVersionId && input.expectedVersionId !== article.currentVersionId) throw new Error('文章已有新版本，请重新加载后改稿')
    const instruction = input.instruction.trim()
    if (!instruction) throw new Error('请填写修改指令')
    const account = this.resolveAccount(article.accountId)
    const framework = input.alignFramework && article.frameworkId
      ? this.database.getFramework(article.frameworkId) : null
    if (input.alignFramework && article.frameworkId && !framework) throw new Error('关联框架已被删除，无法按框架对齐')
    const issue = framework && frameworkIssue(framework.sections)
    if (issue) throw new Error(issue)
    const outline = input.alignFramework ? writingOutline(framework?.rawXml, article.manualOutline) : ''
    const total = input.count
    if (input.revisionMode === 'new-version' && total !== 1) throw new Error('在当前文章生成版本时，只能生成一个结果')
    const evidence = this.database.workflow.getEvidence<import('../../shared/contracts.js').MaterialContext>(article.currentVersionId) ?? buildMaterialContext(this.database, this.resolveMaterials(article.materialIds), instruction)
    const accountXml = account
      ? serializeAccountXml(account.fields, account.redlines, {
          memories: account.memories,
          samples: account.styleSamples
        })
      : ''
    const systemPrompt = withEvidenceRules(this.prompts.render('article.revise'))
    contextBudget(this.database, input.providerId, input.model, systemPrompt + (input.baseMarkdown?.trim() || article.rawMarkdown) + instruction + outline + accountXml + evidence.text)
    const requestId = this.database.workflow.createRequest('revise', {
      reviewTaskId,
      maxTokens: modelOutputTokens(this.database, input.providerId, input.model, 16_000), evidence, references: this.referenceSnapshot(framework, account, this.resolveMaterials(article.materialIds)),
      input, article, save: { frameworkId: article.frameworkId, accountId: article.accountId, materialIds: article.materialIds, manualOutline: article.manualOutline, status: 'draft', source: 'revise', instruction, rawMarkdown: '' },
      messages: [{ role: 'system', content: systemPrompt }, { role: 'user', content: [accountXml || '<账号定位>未选择</账号定位>', `<原稿>\n${escapeXml(input.baseMarkdown?.trim() || article.rawMarkdown)}\n</原稿>`, `<修改指令>\n${escapeXml(instruction)}\n</修改指令>`, outline || '<框架>未要求对齐</框架>', evidence.text].join('\n\n') }]
    } satisfies PreparedArticleRequest, article.rawMarkdown.match(/^#\s+(.+)$/m)?.[1] ?? '改稿', total, article.id, currentGenerationId('articles'))
    const work = Array.from({ length: total }, (_, index) => this.executePrepared(requestId, index + 1, total, onStream, signal))
    return { ...await collect(work), requestId }
  }

  /** 局部选区 AI 改写：仅发送选区前后文语境与账号样文，返回改写后片段供前端 Diff 确认，不直接落库 */
  async reviseSelection(input: ReviseSelectionInput, signal?: AbortSignal): Promise<ReviseSelectionResult> {
    const article = this.database.getArticle(input.articleId)
    if (!article) throw new Error('待改写文章不存在')
    const base = input.baseMarkdown ?? article.rawMarkdown
    const start = Math.max(0, Math.min(input.selectionStart, base.length))
    const end = Math.max(start, Math.min(input.selectionEnd, base.length))
    const originalText = base.slice(start, end)
    if (!originalText.trim()) throw new Error('请先选中需要改写的正文片段')
    const instruction = input.instruction.trim()
    if (!instruction) throw new Error('请输入改写要求')

    const account = this.resolveAccount(article.accountId)
    const accountXml = account
      ? serializeAccountXml(account.fields, account.redlines, {
          memories: account.memories,
          samples: account.styleSamples
        })
      : '<账号定位>未选择</账号定位>'
    const headings = base
      .split('\n')
      .filter((line) => /^#{1,3}\s+\S/.test(line.trim()))
      .slice(0, 20)
      .join('\n')
    const beforeContext = base.slice(Math.max(0, start - 600), start).trim()
    const afterContext = base.slice(end, Math.min(base.length, end + 400)).trim()
    const systemPrompt = withEvidenceRules(this.prompts.render('article.revise-selection'))
    const userContent = [
      accountXml,
      headings ? `<文章目录>\n${escapeXml(headings)}\n</文章目录>` : '',
      beforeContext ? `<上文语境>\n${escapeXml(beforeContext)}\n</上文语境>` : '',
      `<待改写片段>\n${escapeXml(originalText)}\n</待改写片段>`,
      afterContext ? `<下文语境>\n${escapeXml(afterContext)}\n</下文语境>` : '',
      `<改写要求>\n${escapeXml(instruction)}\n</改写要求>`
    ].filter(Boolean).join('\n\n')

    contextBudget(this.database, input.providerId, input.model, systemPrompt + userContent, 6000)
    const response = await this.gateway.chat({
      providerId: input.providerId,
      model: input.model,
      temperature: 0.55,
      maxTokens: modelOutputTokens(this.database, input.providerId, input.model, 6000),
      jsonMode: false,
      signal,
      extractBlock: { tag: '改写结果', occurrence: 'last' },
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userContent }
      ]
    }, { signal })

    const raw = typeof response.extracted === 'string'
      ? response.extracted
      : Array.isArray(response.extracted)
        ? response.extracted.join('\n')
        : response.content
    const revisedText = normalizeSelectionOutput(raw)
    return {
      originalText,
      revisedText,
      providerId: response.providerId,
      model: response.model,
      latencyMs: response.latencyMs
    }
  }

  listRequests(): CreationRequest[] { return this.database.workflow.listCreationRequests() }

  async retry(requestId: string, onStream?: (event: StreamEvent) => void, signal?: AbortSignal, candidateIndex?: number): Promise<GenerateArticlesResult> {
    const request = this.database.workflow.getCreationRequest(requestId)
    if (!request) throw new Error('生成请求不存在')
    if (request.articleId && !this.database.getArticle(request.articleId)) throw new Error('原文章已删除，无法重试')
    const pending = request.results.filter(item => (candidateIndex === undefined || item.index === candidateIndex)
      && (item.status === 'failed' || item.status === 'pending'))
    if (!pending.length) throw new Error('没有需要补生成的候选')
    const taskId = currentGenerationId('articles')
    if (taskId) this.database.workflow.candidates.linkArticleRetry(taskId, requestId, candidateIndex)
    const work = pending.map(item => this.executePrepared(requestId, item.index, request.results.length, onStream, signal))
    return { ...await collect(work, pending.map(item => item.index)), requestId }
  }

  recover(requestId: string, index: number, markdown: string): Article {
    const result = this.database.workflow.getCreationRequest(requestId)?.results.find(item => item.index === index)
    if (!result || result.status === 'running') throw new Error('没有可恢复的内容')
    if (!markdown.trim()) throw new Error('请输入正文后再保存')
    const snapshot = this.database.workflow.getRequestInput<PreparedArticleRequest>(requestId)
    // 人工确认只另存，绝不将部分生成结果写回原稿。
    return this.database.atomic(() => {
      const article = this.database.saveArticle({ ...snapshot.save, rawMarkdown: markdown, source: 'manual' })
      if (snapshot.reviewTaskId) this.database.workflow.linkReviewCandidate(article.id, snapshot.reviewTaskId)
      if (snapshot.evidence) this.database.workflow.saveEvidence(article.currentVersionId, snapshot.evidence)
      for (const reference of snapshot.references ?? []) this.database.createArtifactReference({ ...reference, targetId: article.id })
      const original = snapshot.article
      if (original && this.database.getArticle(original.id)) this.database.createArtifactReference({ sourceType: 'article', sourceId: original.id, sourceVersionId: original.currentVersionId, sourceStatusSnapshot: original.status, targetType: 'article', targetId: article.id })
      return this.database.getArticle(article.id)!
    })
  }

  async continueResult(requestId: string, index: number, onStream?: (event: StreamEvent) => void, signal?: AbortSignal): Promise<GenerateArticlesResult> {
    const result = this.database.workflow.getCreationRequest(requestId)?.results.find(item => item.index === index)
    if (!result?.content || result.completion === 'blocked') throw new Error('该结果无法续写，请调整要求后重新生成')
    const snapshot = this.database.workflow.getRequestInput<PreparedArticleRequest>(requestId)
    const continued: PreparedArticleRequest = { ...snapshot, input: { ...snapshot.input, ...('articleId' in snapshot.input ? { revisionMode: 'new-candidates' as const } : {}), count: 1 }, messages: [...snapshot.messages, { role: 'assistant', content: result.content }, { role: 'user', content: '请补完上述未完成内容，输出一份完整的 Markdown 文章（包括原标题和已有正文），不要重复段落。不要仅输出新增部分。' }] }
    contextBudget(this.database, continued.input.providerId, continued.input.model, continued.messages.map(message => message.content).join(''))
    const nextId = this.database.workflow.createRequest('articleId' in snapshot.input ? 'revise' : 'generate', continued, '续写 · ' + (this.database.workflow.getCreationRequest(requestId)?.title ?? ''), 1, snapshot.article?.id, currentGenerationId('articles'))
    return { ...await collect([this.executePrepared(nextId, 1, 1, onStream, signal)]), requestId: nextId }
  }

  private async executePrepared(requestId: string, index: number, total: number, onStream?: (event: StreamEvent) => void, signal?: AbortSignal): Promise<Article> {
    const prepared = this.database.workflow.getRequestInput<PreparedArticleRequest>(requestId)
    const previous = this.database.workflow.getCreationRequest(requestId)?.results.find(item => item.index === index)
    if (previous?.status === 'succeeded' && previous.articleId) {
      const article = this.database.getArticle(previous.articleId)
      if (!article) throw new Error('已生成结果被删除')
      return article
    }
    if (previous?.status === 'running') throw new Error('该候选正在生成，请等待完成')
    let state: CreationResult = { index, status: 'running', content: '', message: '' }
    this.database.workflow.saveCreationResult(requestId, state)
    onStream?.({ phase: 'start', index: index - 1, total })
    let lastPersisted = 0
    try {
      // 重试、续写沿用原评审快照，不在新版本上套用旧建议。
      if (prepared.reviewTaskId) {
        const task = this.database.getReviewTask(prepared.reviewTaskId)
        const source = prepared.article
        if (!task || !source || task.articleId !== source.id || task.articleVersionId !== source.currentVersionId ||
            !['completed', 'partial'].includes(task.status) || this.database.getArticle(source.id)?.currentVersionId !== source.currentVersionId)
          throw new Error('评审基线已变化，请对当前版本重新评审')
        this.database.workflow.assertSaved(source.id)
      }
      const response = await callModelWithFallback(this.gateway, {
        providerId: prepared.input.providerId, model: prepared.input.model, maxTokens: prepared.maxTokens ?? 16_000,
        temperature: prepared.article ? 0.45 : 0.7, jsonMode: false, signal,
        messages: [...prepared.messages.map(message => message.role === 'system' && typeof message.content === 'string'
          ? { ...message, content: withEvidenceRules(message.content) } : message), { role: 'user', content: `<${prepared.article ? '改稿' : '写作'}任务>第 ${index} 个独立${prepared.article ? '改稿' : '成稿'}候选。</${prepared.article ? '改稿' : '写作'}任务>` }]
      }, { signal, onDelta: delta => {
        state.content += delta
        onStream?.({ phase: 'delta', index: index - 1, total, delta })
        if (Date.now() - lastPersisted > 700) { this.database.workflow.saveCreationResult(requestId, state); lastPersisted = Date.now() }
      }, onRetry: () => { state.content = ''; this.database.workflow.saveCreationResult(requestId, state); onStream?.({ phase: 'start', index: index - 1, total }) } })
      state.content = response.content
      state.completion = contentCompletion(response.content, response.finishReason)
      // 缺少或无法识别结束标记但内容非空：照常落库，并在结果里提示核对完整性（截断与拒绝仍判失败）
      if (state.completion !== 'complete' && state.completion !== 'unverified') throw new Error(completionMessage[state.completion])
      if (isArticleFailureMessage(response.content)) {
        state.completion = 'invalid'
        throw new Error('模型返回的是未完成或拒绝说明，未生成可用成稿；原始回复已保留，可调整要求后重试')
      }
      const normalized = normalizeMarkdown(response.content, resolveFallbackTitle(this.database, prepared))
      let markdown = normalized.markdown
      // 文风体检自动修正：生成后立即执行"体检→改写→复检"循环，轨迹并入结果消息
      let polishSummary = ''
      if ('polish' in prepared.input && prepared.input.polish) {
        const polish = await this.polishCandidate(prepared, markdown, signal)
        markdown = polish.markdown
        polishSummary = polish.summary
      }
      if (signal?.aborted) throw new GatewayError('CancelledError', '已取消本次生成')
      const original = prepared.article
      const claimNotice = !original && !prepared.evidence?.fragments.length && hasExperienceClaim(markdown) ? UNSUPPORTED_EXPERIENCE_NOTICE : ''
      const revise = 'revisionMode' in prepared.input ? prepared.input : undefined
      const current = original ? this.database.getArticle(original.id) : null
      if (original && !current) throw new Error('原文章已删除，生成内容已保留')
      const unchanged = current?.currentVersionId === original?.currentVersionId && (original ? this.database.workflow.getDraft(original.id)?.revision ?? 0 : 0) === (revise?.draftRevision ?? 0)
      const targetId = revise?.revisionMode === 'new-version' && unchanged ? original?.id : undefined
      const article = this.database.atomic(() => {
        const article = this.database.saveArticle({ ...prepared.save, id: targetId, rawMarkdown: markdown, providerId: response.providerId, model: response.model,
          expectedVersionId: targetId ? original?.currentVersionId : undefined, draftRevision: targetId ? revise?.draftRevision : undefined })
        if (prepared.reviewTaskId) this.database.workflow.linkReviewCandidate(article.id, prepared.reviewTaskId)
        if (prepared.evidence) this.database.workflow.saveEvidence(article.currentVersionId, prepared.evidence)
        for (const reference of prepared.references ?? []) this.database.createArtifactReference({ ...reference, targetId: article.id })
        if (original && !targetId) this.database.createArtifactReference({ sourceType: 'article', sourceId: original.id, sourceVersionId: original.currentVersionId, sourceStatusSnapshot: original.status, targetType: 'article', targetId: article.id })
        state = { ...state, status: 'succeeded', content: markdown, articleId: article.id, message: [revise?.revisionMode === 'new-version' && !targetId ? '原文章或工作草稿已变化，已安全另存为备选稿，请比较后采纳' : '', state.completion === 'unverified' ? '未确认结束标记，请核对内容是否完整' : '', claimNotice, ...normalized.notes, polishSummary].filter(Boolean).join('；') }
        this.database.workflow.saveCreationResult(requestId, state)
        return this.database.getArticle(article.id)!
      })
      onStream?.({ phase: 'complete', index: index - 1, total })
      return article
    } catch (error) {
      onStream?.({ phase: 'error', index: index - 1, total, message: error instanceof Error ? error.message : '生成失败' })
      this.database.workflow.saveCreationResult(requestId, { ...state, status: 'failed', completion: state.completion ?? (state.content ? 'interrupted' : 'invalid'), message: error instanceof Error ? error.message : '生成失败' })
      throw error
    }
  }

  /** 文风体检与事实线索多轮自动修正：把确定性体检 + 无依据数字提示交给当前模型改写并复检 */
  private async polishCandidate(prepared: PreparedArticleRequest, markdown: string, signal?: AbortSignal): Promise<{ markdown: string; summary: string }> {
    const outcome = await polishMarkdown(markdown, {
      evidenceFragments: prepared.evidence?.fragments,
      callRevise: async (base, instruction) => {
        const response = await callModelWithFallback(this.gateway, {
          providerId: prepared.input.providerId,
          model: prepared.input.model,
          maxTokens: prepared.maxTokens ?? 16_000,
          temperature: 0.4,
          jsonMode: false,
          signal,
          messages: [
            { role: 'system', content: withEvidenceRules(this.prompts.render('article.revise')) },
            { role: 'user', content: [`<原稿>\n${escapeXml(base)}\n</原稿>`, `<修改指令>\n${escapeXml(instruction)}\n</修改指令>`].join('\n\n') }
          ]
        }, { signal })
        return response.content
      }
    })
    return { markdown: outcome.markdown, summary: outcome.summary }
  }

  private resolveAccount(id: string | undefined) {
    const account = id ? this.database.getAccount(id) : null
    if (id && !account) throw new Error('所选账号定位不存在')
    return account
  }

  private resolveMaterials(ids: string[]): Material[] {
    const requested = [...new Set(ids)]
    const materials = this.database.listMaterials().filter((material) => requested.includes(material.id) && material.kind !== 'image')
    if (materials.length !== requested.length) throw new Error('部分素材不存在，或图片素材不能作为正文依据')
    return materials
  }

  private referenceSnapshot(framework: ReturnType<AppDatabase['getFramework']>, account: ReturnType<AppDatabase['getAccount']>, materials: Material[]): NonNullable<PreparedArticleRequest['references']> {
    const references: NonNullable<PreparedArticleRequest['references']> = []
    if (framework) references.push({ sourceType: 'framework', sourceId: framework.id, sourceVersionId: framework.currentVersionId, sourceStatusSnapshot: framework.status, targetType: 'article' })
    if (account) references.push({ sourceType: 'account-profile', sourceId: account.id, sourceVersionId: account.currentVersionId, sourceStatusSnapshot: account.status, targetType: 'article' })
    for (const material of materials) references.push({ sourceType: 'material', sourceId: material.id, sourceVersionId: material.id, sourceStatusSnapshot: 'locked', targetType: 'article' })
    return references
  }

}

/** 只拦截明确的短回复，保留无标题的正常正文，避免将小说对白误判为拒绝。 */
export function isArticleFailureMessage(content: string): boolean {
  const text = content.trim()
  if (!text || text.length > 300 || /^ {0,3}#[ \t]+\S/m.test(text)) return false
  const compact = text.replace(/\s+/g, ' ')
  return /^(?:抱歉|对不起|很遗憾)[，,:：!！\s]*(?:我|本次|这(?:一)?篇|该(?:请求|任务|内容))?(?:目前|暂时|仍然|确实)?(?:无法|不能|未能|没有|没法)[^。！？\n]{0,50}(?:生成|输出|完成|撰写|写出|提供|满足|遵循|按要求)/i.test(compact)
    || /^(?:i(?:'m| am) sorry|sorry)[,.!\s]+(?:but\s+)?i\s+(?:cannot|can't|am unable to|could not)\s+(?:generate|write|provide|complete|fulfill|comply)\b/i.test(compact)
}

export function normalizeMarkdown(content: string, fallbackTitle?: string): { markdown: string; notes: string[] } {
  const notes: string[] = []
  const wholeFence = content.trim().match(/^```(?:markdown|md)?[^\n]*\r?\n([\s\S]*?)\r?\n?```\s*$/i)
  const working = (wholeFence ? wholeFence[1] : content).replace(/^\uFEFF/, '')
  if (!working.trim()) throw new Error('模型未返回可用成稿')
  const lines = working.split(/\r?\n/)
  const headingIdx = lines.findIndex(isFirstLevelHeading)
  if (headingIdx === -1) {
    const title = (fallbackTitle ?? '').trim() || '未命名文章'
    notes.push('已自动补充标题')
    return { markdown: `# ${title}\n\n${working.trim()}`.trim(), notes }
  }
  if (lines.slice(0, headingIdx).join('\n').trim().length > 0) {
    notes.push('已移除标题前的前言')
    const kept = lines.slice(headingIdx)
    while (kept.length && kept[kept.length - 1].trim() === '') kept.pop()
    if (kept.length && kept[kept.length - 1].trim() === '```') kept.pop()
    return { markdown: kept.join('\n').trim(), notes }
  }
  return { markdown: working.trim(), notes }
}

function isFirstLevelHeading(line: string): boolean {
  return /^ {0,3}#[ \t]+\S/.test(line)
}

function firstHeadingText(md: string): string | undefined {
  for (const line of md.split(/\r?\n/)) {
    const matched = line.match(/^ {0,3}#[ \t]+(\S.*)$/)
    if (matched) return matched[1].trim()
  }
  return undefined
}

function resolveFallbackTitle(database: AppDatabase, prepared: PreparedArticleRequest): string | undefined {
  const fromOriginal = prepared.article ? firstHeadingText(prepared.article.rawMarkdown) : undefined
  if (fromOriginal) return fromOriginal
  const frameworkId = prepared.save?.frameworkId
  const framework = frameworkId ? database.getFramework(frameworkId) : null
  if (framework?.manualTopic?.trim()) return framework.manualTopic.trim()
  const topic = framework?.topicId ? database.getTopic(framework.topicId) : null
  if (topic?.seedKeyword?.trim()) return topic.seedKeyword.trim()
  return undefined
}

export function normalizeSelectionOutput(content: string): string {
  const tagged = content.match(/<改写结果[^>]*>([\s\S]*?)<\/改写结果>/i)?.[1] ?? content
  const fenced = tagged.trim().match(/^```(?:markdown|md)?\s*([\s\S]*?)```$/i)?.[1]
  const text = (fenced ?? tagged).trim()
  if (!text) throw new Error('模型未返回有效改写片段，请重试')
  return text
}

async function collect<T>(work: Array<Promise<T>>, indices?: number[]): Promise<{ articles: T[]; failed: Array<{ index: number; message: string }> }> {
  const settled = await Promise.allSettled(work)
  const articles: T[] = []
  const failed: Array<{ index: number; message: string }> = []
  settled.forEach((result, index) => {
    if (result.status === 'fulfilled') articles.push(result.value)
    else failed.push({ index: indices?.[index] ?? index + 1, message: result.reason instanceof Error ? result.reason.message.slice(0, 300) : '生成失败，请重试' })
  })
  return { articles, failed }
}

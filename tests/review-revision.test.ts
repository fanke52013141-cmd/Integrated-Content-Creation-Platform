import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppDatabase } from '../src/main/database.js'
import type { ModelGateway } from '../src/main/gateway/model-gateway.js'
import type { UnifiedRequest } from '../src/main/gateway/types.js'
import { UnsavedDraftError } from '../src/main/repositories/workflow-repository.js'
import { ArticleGenerator } from '../src/main/services/article-generator.js'
import { addManualReviewProblem } from '../src/main/services/manual-review-problem.js'
import { ReviewService } from '../src/main/services/review-service.js'
import { TitleDigestService } from '../src/main/services/title-digest-service.js'
import { reviewAnchorLocation } from '../src/shared/review-revision.js'
import { makePromptRegistryStub } from './helpers/prompt-registry-stub.js'

describe('评审后改稿和明确采纳', () => {
  let db: AppDatabase
  beforeEach(() => { db = new AppDatabase(':memory:') })
  afterEach(() => db.close())

  function prepare() {
    db.saveProvider({
      id: 'p', displayName: '回归测试', protocol: 'openai-compatible', baseUrl: 'http://127.0.0.1:9000/v1',
      defaultModel: 'm', enabled: true, isRelay: false,
      capabilities: { chat: true, jsonMode: false, streaming: false, vision: false, image: false },
      models: [{ modelId: 'm', displayName: '本地模拟', reasoningVariants: [], isDefault: true, enabled: true }]
    })
    const original = db.saveArticle({ source: 'manual', status: 'draft', materialIds: [], manualOutline: '', rawMarkdown: '# 标题\n\n原段落。' })
    const issue = { articleId: original.id, articleVersionId: original.currentVersionId, position: '开头', issue: '缺少例子', anchor: '原段落', suggestion: '加入具体案例', severity: 'medium' as const }
    const keep = addManualReviewProblem(db, issue)
    const taskId = db.listReviewTasks(original.id)[0].id
    const skip = addManualReviewProblem(db, { ...issue, taskId, suggestion: '不要传给模型的建议' })
    db.updateReviewProblem({ ...skip, adopted: false })
    const chat = vi.fn(async (_request: UnifiedRequest) => ({ providerId: 'p', model: 'm', content: '# 标题\n\n新段落。', finishReason: 'stop' }))
    const gateway = { chat } as unknown as ModelGateway
    const prompts = makePromptRegistryStub()
    const articles = new ArticleGenerator(db, gateway, prompts)
    const reviews = new ReviewService(db, gateway, articles)
    const titles = new TitleDigestService(db, gateway, prompts)
    const generate = () => reviews.apply(taskId, 'p', 'm', { selectedProblemIds: [keep.id] })
    const adopt = (candidate: typeof original, base = original) => titles.adoptCandidate({
      articleId: original.id, candidateId: candidate.id, expectedVersionId: base.currentVersionId,
      expectedCandidateVersionId: candidate.currentVersionId
    })
    return { original, taskId, issue, keep, skip, chat, generate, adopt, articles }
  }

  it('生成只用选择项，按任务找回候选；显式采纳后原文保留历史且重复点击不产生 V3', async () => {
    const { original, taskId, chat, generate, adopt } = prepare()
    const candidate = await generate()
    const prompt = chat.mock.calls[0][0].messages.map(m => m.content).join('')
    expect(prompt).toContain('加入具体案例')
    expect(prompt).toContain('原文：原段落')
    expect(prompt).not.toContain('不要传给模型的建议')
    expect(db.getReviewTask(taskId)).toMatchObject({ status: 'completed', candidateIds: [candidate.id] })
    expect(db.workflow.isReviewCandidate(candidate.id)).toBe(true)
    const origin = { articleId: original.id, taskId }
    expect(candidate.reviewCandidateOf).toEqual(origin)
    expect(db.workflow.getSummary(candidate.id)?.reviewCandidateOf).toEqual(origin)
    expect(db.workflow.getSummary(original.id)?.reviewCandidateOf).toBeUndefined()
    expect(() => db.removeArticle(original.id)).toThrow('评审备选稿')
    expect(db.workflow.isReviewCandidate(original.id)).toBe(false)
    expect(db.getArticle(original.id)?.rawMarkdown).toBe(original.rawMarkdown)
    db.workflow.saveDraft({ articleId: original.id, baseVersionId: original.currentVersionId, content: original.rawMarkdown })
    const saved = adopt(candidate)
    expect(saved).toMatchObject({ id: original.id, versionCount: 2, rawMarkdown: candidate.rawMarkdown })
    expect(saved.versions.some(v => v.rawMarkdown === original.rawMarkdown)).toBe(true)
    expect(db.workflow.getDraft(original.id)).toBeNull()
    expect(db.getReviewTask(taskId)?.status).toBe('applied')
    expect(() => adopt(candidate)).toThrow('原文章已有新版本')
    await expect(generate()).rejects.toThrow('已采纳')
    expect(db.getArticle(original.id)?.versionCount).toBe(2)
  })

  it('勾选项为空或临时被另一窗口更改时，不调用模型', async () => {
    const { taskId, chat, skip, generate } = prepare()
    db.setReviewTaskProblemsAdopted(taskId, false)
    await expect(generate()).rejects.toThrow('请至少选择')
    db.updateReviewProblem({ ...skip, adopted: true })
    await expect(generate()).rejects.toThrow('所选意见已变化')
    expect(chat).not.toHaveBeenCalled()
  })

  it('生成期间原文改变，保留候选但重新打开也不能把旧底稿覆盖到新版', async () => {
    const { original, generate, adopt, taskId } = prepare()
    const pending = generate()
    const next = db.saveArticle({ ...original, source: 'manual', rawMarkdown: '并行改动 V2' })
    const candidate = await pending
    expect(() => adopt(candidate)).toThrow('原文章已有新版本')
    expect(() => adopt(candidate, next)).toThrow('备选稿基于第 1 版')
    expect(db.getArticle(original.id)?.rawMarkdown).toBe('并行改动 V2')
    expect(db.getReviewTask(taskId)).toMatchObject({ status: 'completed', candidateIds: [candidate.id] })
  })

  it.each(['original', 'candidate'])('未保存的 %s 内容不丢弃，也不按旧快照采纳', async key => {
    const { original, generate, adopt } = prepare()
    const candidate = await generate()
    const edited = key === 'original' ? original : candidate
    db.workflow.saveDraft({ articleId: edited.id, baseVersionId: edited.currentVersionId, content: '未保存的内容' })
    expect(() => adopt(candidate)).toThrow(UnsavedDraftError)
    expect(db.workflow.getDraft(edited.id)?.content).toBe('未保存的内容')
    expect(db.getArticle(original.id)?.versionCount).toBe(1)
  })

  it('编辑候选保存后须比较新版本，采纳的是手改内容', async () => {
    const { original, generate, adopt } = prepare()
    const candidate = await generate()
    const draft = db.workflow.saveDraft({ articleId: candidate.id, baseVersionId: candidate.currentVersionId, content: '# 标题\n\n我手改的。' })
    const edited = db.commitWorkDraft(candidate.id, draft.revision)
    expect(() => adopt(candidate)).toThrow('候选已有新版本')
    expect(adopt(edited)).toMatchObject({ id: original.id, versionCount: 2, rawMarkdown: draft.content })
  })

  it('失败候选从创作记录重试，仍关联原评审任务', async () => {
    const { chat, taskId, generate, articles, adopt } = prepare()
    chat.mockResolvedValueOnce({ providerId: 'p', model: 'm', content: '# 截断', finishReason: 'length' })
    await expect(generate()).rejects.toThrow()
    const result = await articles.retry(articles.listRequests()[0].id)
    expect(result.failed).toHaveLength(0)
    expect(db.getReviewTask(taskId)?.candidateIds).toEqual([result.articles[0].id])
    adopt(result.articles[0])
    expect(db.getReviewTask(taskId)?.status).toBe('applied')
  })

  it('手工问题摘录不匹配不能保存', () => {
    const { issue } = prepare()
    expect(() => addManualReviewProblem(db, { ...issue, anchor: '编造的摘录' })).toThrow('原文摘录')
  })
})

describe('侧栏意见的精确定位', () => {
  it('允许前方插字；正文、选区均为 UTF-16 下标', () => {
    expect(reviewAnchorLocation('原段落', '原段落。', '📌 原段落。', false)).toEqual({ start: 3, end: 6 })
  })
  it.each([
    ['旧版', '原文', '原文', true],
    ['重复', '原文和原文', '原文', false],
    ['新重复', '原文', '原文和原文', false],
    ['改字', '原文', '原稿', false],
    ['无摘录', '', '', false]
  ] as const)('%s 时不猜位置', (_, source, draft, stale) => {
    expect(reviewAnchorLocation(source ? '原文' : undefined, source, draft, stale).reason).toBeTruthy()
  })
})

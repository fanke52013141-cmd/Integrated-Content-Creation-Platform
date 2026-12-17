import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AppDatabase } from '../src/main/database.js'
import { extractTaggedBlock } from '../src/main/gateway/extract-block.js'
import type { ModelGateway } from '../src/main/gateway/model-gateway.js'
import { GatewayError, type UnifiedRequest, type UnifiedResponse } from '../src/main/gateway/types.js'
import { ArticleGenerator } from '../src/main/services/article-generator.js'
import { addManualReviewProblem } from '../src/main/services/manual-review-problem.js'
import { TaskRunner } from '../src/main/services/task-runner.js'
import { generationOutcome } from '../src/main/services/generation-outcome.js'
import { splitReviewSections } from '../src/main/services/review-sections.js'
import { ReviewService } from '../src/main/services/review-service.js'
import type { StreamEvent } from '../src/shared/contracts.js'
import { makePromptRegistryStub } from './helpers/prompt-registry-stub.js'

const articleBody = '# 核查一篇草稿\n\n第一部分概述。'.padEnd(1230, '甲')
  .concat('\n\n## 原始材料核对\n第二部分论证。').padEnd(2467, '乙')
const xml = (tag: string) => `<评审意见>位置：正文｜严重程度：中｜问题：${tag}｜建议：补充依据｜类型：事实｜原文摘录：第二部分论证\n总体建议：请核查。${tag}</评审意见>`
const clipped = { content: xml('不能入库的半截回复'), finishReason: 'length' }
const databases: AppDatabase[] = []
afterEach(() => { while (databases.length) databases.pop()!.close() })
type Reply = Pick<UnifiedResponse, 'content' | 'finishReason'> | Error

function fixture(replies: Reply[], opts: { text?: string; contextLimit?: number; outputLimit?: number } = {}) {
  const db = new AppDatabase(':memory:')
  databases.push(db)
  const model = 'mock'
  db.saveProvider({
    id: 'p', displayName: '本地', protocol: 'openai-compatible', baseUrl: 'http://127.0.0.1:1/v1', defaultModel: model, enabled: true, isRelay: false,
    capabilities: { chat: true, jsonMode: false, streaming: true, vision: false, image: false },
    models: [{ modelId: model, displayName: model, reasoningVariants: [], isDefault: true, enabled: true, contextLimit: opts.contextLimit, outputLimit: opts.outputLimit }]
  })
  const article = db.saveArticle({ rawMarkdown: opts.text ?? articleBody, materialIds: [], manualOutline: '', source: 'manual', status: 'draft' })
  const role = db.listReviewRoles()[0]
  const requests: UnifiedRequest[] = []
  const events: StreamEvent[] = []
  const chatStream = async (request: UnifiedRequest): Promise<UnifiedResponse> => {
    requests.push(request)
    const response = replies.shift()
    if (!response) throw new Error('意外请求')
    if (response instanceof Error) throw response
    const block = extractTaggedBlock(response.content, request.extractBlock!)
    return { providerId: request.providerId, model, latencyMs: 1, extractionMatched: block.matched, extracted: block.value, jsonModeSimulated: false, ...response }
  }
  const gateway = { chatStream } as unknown as ModelGateway
  const service = new ReviewService(db, gateway, new ArticleGenerator(db, gateway, makePromptRegistryStub()))
  const input = { articleId: article.id, roleIds: [role.id], fallbackModel: model, fallbackProviderId: 'p' }
  const start = (retryTaskId?: string) => service.start({ ...input, retryTaskId }, event => events.push(event))
  return { db, article, role, requests, service, events, input, start, gateway }
}

describe('长稿评审恢复：不采用明确截断的输出，不丢已通过的意见', () => {
  it('同一篇 2467 字稿先完整评审，主动限制问题数，不默认多次调用', async () => {
    const { requests, start } = fixture([{ content: xml('完整结果') }])
    expect((await start()).task.status).toBe('completed')
    expect(requests).toHaveLength(1)
    expect(requests[0].messages[0].content).toContain('至多 3 条')
    expect(requests[0].messages[1].content).toContain(articleBody)
  })

  it('长度截断后只二分一次，章节边界无遗漏、无重叠，原文锚点只承认所在段', async () => {
    const { start, requests, events } = fixture([clipped, { content: xml('开头') }, { content: xml('结尾') }], { outputLimit: 4096 })
    const result = await start()
    expect(requests).toHaveLength(3)
    expect(requests.every(r => r.maxTokens === 4096)).toBe(true)
    const parts = requests.slice(1).map(r => String(r.messages[1].content).match(/<成稿>\n([\s\S]*?)\n<\/成稿>/)![1])
    expect(parts.join('')).toBe(articleBody)
    expect(parts[1].startsWith('## 原始材料核对')).toBe(true)
    expect(result.task.status).toBe('completed')
    const opinion = result.task.opinions.find(item => item.roleId)!
    expect(opinion.rawXml).not.toContain('不能入库')
    expect(opinion.problems.map(item => item.issue)).toEqual(['开头', '结尾'])
    expect(opinion.problems.map(item => item.anchor)).toEqual([undefined, '第二部分论证'])
    expect(opinion.problems[1].position).toContain('第 2/2 段')
    expect(events.filter(x => x.phase === 'complete')).toHaveLength(1)
    expect(events.some(x => x.delta?.includes('正在分段评审'))).toBe(true)
  })

  it('推理耗尽且空正文也能二分；整稿超出上下文不先发无效请求', async () => {
    const error = new GatewayError('ParseError', '空正文')
    error.outputTruncated = true
    error.retryable = false
    for (const [replies, contextLimit] of [[[error], 32768], [[], 8000]] as const) {
      const { start, requests } = fixture([...replies, { content: xml('首段') }, { content: xml('尾段') }], { contextLimit })
      expect((await start()).task.status).toBe('completed')
      expect(requests).toHaveLength(replies.length + 2)
      expect(requests.at(-1)!.messages[0].content).toContain('第 2/2 段')
    }
  })

  it('一段成功时标为 partial；原任务仅补缺段，已取消采纳的问题及机器体检不重建', async () => {
    const { start, requests, db, article, events } = fixture([clipped, { content: xml('上半') }, clipped, { content: xml('下半') }])
    const first = await start()
    expect(first.task.status).toBe('partial')
    expect(generationOutcome(first, false).status).toBe('partial')
    expect(first.failed[0].recovery?.missing).toEqual([2])
    expect(first.failed[0].message).toContain('缺第 2 段')
    expect(events.at(-1)?.phase).toBe('error')
    const problem = first.task.opinions.find(item => item.roleId)!.problems[0]
    db.updateReviewProblem({ ...problem, adopted: false })
    const recovered = await start(first.task.id)
    expect(requests).toHaveLength(4)
    expect(requests.at(-1)!.messages[0].content).toContain('第 2/2 段')
    expect(recovered.task.id).toBe(first.task.id)
    expect(generationOutcome(recovered, false).status).toBe('succeeded')
    expect(db.listReviewTasks(article.id)).toHaveLength(1)
    expect(recovered.task.opinions).toHaveLength(2)
    const problems = recovered.task.opinions.find(op => op.roleId)!.problems
    expect(problems[0]).toMatchObject({ id: problem.id, issue: '上半', adopted: false })
    expect(problems[1]).toMatchObject({ issue: '下半', adopted: true })
    await expect(start(first.task.id)).rejects.toThrow('状态已变化')
    expect(requests).toHaveLength(4)
  })

  it('两段均截断不能把机器体检算成功，也不再自动重试', async () => {
    const { start, requests } = fixture([clipped, clipped, { ...clipped, finishReason: 'max_tokens' }])
    const result = await start()
    expect(result.task.status).toBe('failed')
    expect(generationOutcome(result, false)).toMatchObject({ status: 'failed', resultIds: [] })
    expect(result.task.opinions.map(x => x.roleName)).toEqual(['机器体检'])
    expect(result.failed[0].recovery?.missing).toEqual([1, 2])
    expect(requests).toHaveLength(3)
  })

  it('角色设置或文章改变不得将旧结果合并到新基线', async () => {
    const { start, requests, db, article, role } = fixture([clipped, { content: xml('旧结果') }, clipped])
    const first = await start()
    db.saveReviewRole({ ...role, systemPrompt: '完全不同的要求' })
    const changed = await start(first.task.id)
    expect(changed.task.status).toBe('partial')
    expect(changed.failed[0].message).toContain('模型或依据已变化')
    db.saveArticle({ ...article, rawMarkdown: '# 新版本\n正文', source: 'manual' })
    await expect(start(first.task.id)).rejects.toThrow('版本或评审状态已变化')
    expect(requests).toHaveLength(3)
  })

  it('未闭合输出、鉴权异常、主动取消都不触发分段', async () => {
    const auth = new GatewayError('AuthError', '401')
    auth.retryable = false
    const cases: Reply[] = [
      auth, new GatewayError('CancelledError', '已取消'), { content: '不能解析这篇稿子' },
      { content: xml('未闭合').replace('</评审意见>', '') }, { content: xml('不允许入库'), finishReason: 'content_filter' }
    ]
    for (const response of cases) {
      const { start, requests } = fixture([response])
      expect((await start()).task.status).toBe('failed')
      expect(requests).toHaveLength(1)
    }
  })

  it('并发补审时第二次结果不能重复合并', async () => {
    const { start, db, article, requests } = fixture([
      clipped, { content: xml('上半') }, clipped, { content: xml('下半') }, { content: xml('重复') }
    ])
    const initial = await start()
    const sends = await Promise.allSettled([start(initial.task.id), start(initial.task.id)])
    expect(sends.filter(item => item.status === 'fulfilled')).toHaveLength(1)
    expect(requests).toHaveLength(4)
    const task = db.listReviewTasks(article.id)[0]
    expect(task.status).toBe('completed')
    expect(task.opinions.find(item => item.roleId)!.problems).toHaveLength(2)
  })

  it('补审过程中改稿，返回结果不能污染新版本或覆盖旧任务', async () => {
    const { start, db, article } = fixture([clipped, { content: xml('旧稿头部') }, clipped, { content: xml('旧稿结尾') }])
    const initial = await start()
    const flight = start(initial.task.id)
    db.saveArticle({ ...article, rawMarkdown: '# 评审进行中改动了正文', source: 'manual' })
    await expect(flight).rejects.toThrow('未合并本次补审结果')
    expect(db.getReviewTask(initial.task.id)).toEqual(initial.task)
  })

  it('重新打开 SQLite 后只补缺段，保留人工意见、证据、勾选和原任务的备选关联', async () => {
    const { start, db, article, requests, gateway, input } = fixture([
      clipped, { content: xml('上半').replace('第二部分论证', '第一部分概述｜片段ID：s1｜依据摘录：可核查的材料原文') }, clipped, { content: xml('下半') }
    ])
    db.workflow.saveEvidence(article.currentVersionId, {
      text: 's1：可核查的材料原文', fragments: [{ id: 's1', title: '试验素材', text: '可核查的材料原文' }]
    })
    const initial = (await start()).task
    const first = initial.opinions.find(op => op.roleId)!.problems[0]
    db.updateReviewProblem({ ...first, adopted: false })
    const manual = addManualReviewProblem(db, {
      taskId: initial.id, position: '正文', severity: 'low', issue: '手动记录', suggestion: '保留这条', anchor: '第二部分论证'
    })
    const candidate = db.saveArticle({ rawMarkdown: '# 备选稿', materialIds: [], manualOutline: '', source: 'manual', status: 'draft' })
    db.workflow.linkReviewCandidate(candidate.id, initial.id)
    const dir = mkdtempSync(join(tmpdir(), 'review-resume-'))
    const file = join(dir, 'moliu.db')
    try {
      db.backupTo(file)
      const reopened = new AppDatabase(file)
      try {
        const service = new ReviewService(reopened, gateway, new ArticleGenerator(reopened, gateway, makePromptRegistryStub()))
        await expect(service.start({ ...input, articleId: candidate.id })).rejects.toThrow('回原文对比')
        const recovered = await service.start({ ...input, retryTaskId: initial.id })
        expect(requests).toHaveLength(4)
        expect(requests.at(-1)!.messages[0].content).toContain('第 2/2 段')
        expect(reopened.listReviewTasks(article.id)).toHaveLength(1)
        expect(recovered.task).toMatchObject({ id: initial.id, status: 'completed', candidateIds: [candidate.id] })
        expect(recovered.task.opinions.flatMap(op => op.problems)).toContainEqual(manual)
        expect(recovered.task.opinions.find(op => op.roleId)!.problems[0]).toMatchObject({
          id: first.id, adopted: false, anchor: '第一部分概述', evidence: { status: 'source-matched', fragmentId: 's1' }
        })
        expect(reopened.getArticle(article.id)?.currentVersionId).toBe(article.currentVersionId)
      } finally { reopened.close() }
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('补审仍然失败只保留原任务的部分结果，本次任务台账不能把旧意见算作成功', async () => {
    const { start, db, service, input, requests } = fixture([clipped, { content: xml('首段') }, clipped, clipped])
    const initial = (await start()).task
    const runner = new TaskRunner(db, () => {})
    const result = await runner.run({ domain: 'reviews' }, signal => service.start({ ...input, retryTaskId: initial.id }, undefined, signal))
    expect(requests).toHaveLength(4)
    expect(result.task.status).toBe('partial')
    expect(result.task.opinions).toEqual(initial.opinions)
    expect(generationOutcome(result, false)).toMatchObject({ status: 'failed', resultIds: [] })
    expect(db.listGenerationTasks()[0]).toMatchObject({ status: 'failed', domain: 'reviews' })
  })

  it('首轮只失败一个角色，重跑不能错用角色，成功时台账只关联新增结果', async () => {
    const { db, service, input, requests } = fixture([{ content: xml('成功角色') }, { content: '无效' }, { content: xml('重试角色') }])
    const ids = db.listReviewRoles().slice(0, 2).map(role => role.id)
    const { task } = await service.start({ ...input, roleIds: ids })
    expect(task.status).toBe('partial')
    await expect(service.start({ ...input, retryTaskId: task.id })).rejects.toThrow('状态已变化')
    expect(requests).toHaveLength(2)
    const result = await service.start({ ...input, roleIds: [ids[1]], retryTaskId: task.id })
    expect(requests).toHaveLength(3)
    const added = result.task.opinions.find(op => op.roleId === ids[1])!
    expect(generationOutcome(result, false)).toMatchObject({ status: 'succeeded', resultIds: [added.id] })
    expect(result.task.opinions.filter(op => op.roleId)).toHaveLength(2)
  })

  it('无天然分隔的正文不丢字，不在代理对中间切分', () => {
    const body = '甲'.repeat(600) + '🍀' + '乙'.repeat(600)
    const sections = splitReviewSections(body)
    expect(sections.map(section => section.text).join('')).toBe(body)
    expect(sections[0].text.endsWith('🍀')).toBe(true)
    expect(splitReviewSections('很短的文章')).toEqual([])
  })
})

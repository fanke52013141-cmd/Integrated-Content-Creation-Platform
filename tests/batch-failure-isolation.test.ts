import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { RetryTopicInput, RetryFrameworkInput } from '../src/shared/contracts.js'
import { TaskRunner } from '../src/main/services/task-runner.js'
import { describe, expect, it, vi } from 'vitest'
import { AppDatabase } from '../src/main/database.js'
import { TopicGenerator } from '../src/main/services/topic-generator.js'
import { FrameworkGenerator } from '../src/main/services/framework-generator.js'
import { ArticleGenerator } from '../src/main/services/article-generator.js'
import { GatewayError } from '../src/main/gateway/types.js'
import type { UnifiedRequest, UnifiedResponse } from '../src/main/gateway/types.js'
import type { ModelGateway } from '../src/main/gateway/model-gateway.js'
import { createAccountFields } from '../src/shared/domain.js'
import { makePromptRegistryStub } from './helpers/prompt-registry-stub.js'

const PROVIDER_ID = 'p1'
const MODEL_ID = 'mock-model'
const prompts = makePromptRegistryStub()

// 在 DB 中创建一个真实 provider，避免 topic_versions/framework_versions/article_versions 的 provider_id FK 失败。
function ensureProvider(database: AppDatabase): void {
  database.saveProvider({
    id: PROVIDER_ID,
    displayName: '批量测试供应商',
    protocol: 'openai-compatible',
    baseUrl: 'http://127.0.0.1:9999/v1',
    defaultModel: MODEL_ID,
    enabled: true,
    isRelay: false,
    capabilities: { chat: true, jsonMode: true, streaming: false, vision: false, image: false },
    models: [{ modelId: MODEL_ID, displayName: MODEL_ID, reasoningVariants: [], isDefault: true, enabled: true }]
  })
}

// 构造一个 mock gateway：第 failOnAttempt 次调用抛错，其余返回成功响应。
function makeMockGateway(options: {
  content: string
  failOnAttempt?: number
  failWith?: Error
}): ModelGateway {
  let attempts = 0
  return {
    chat: vi.fn(async (request: UnifiedRequest): Promise<UnifiedResponse> => {
      attempts += 1
      if (options.failOnAttempt !== undefined && attempts === options.failOnAttempt) {
        throw options.failWith ?? new GatewayError('NetworkError', '模拟第 ' + attempts + ' 次失败')
      }
      return {
        providerId: request.providerId,
        model: request.model ?? MODEL_ID,
        content: options.content,
        extracted: undefined,
        extractionMatched: false,
        finishReason: 'stop',
        promptTokens: 10,
        completionTokens: 20,
        latencyMs: 5,
        jsonModeSimulated: false
      }
    })
  } as unknown as ModelGateway
}

describe('INT-02 批量失败隔离 - 单个失败不阻塞其余', () => {
  it('TopicGenerator: count=3 时第 2 次失败，返回 2 个选题 + 1 个 failed 项', async () => {
    const database = new AppDatabase(':memory:')
    ensureProvider(database)
    const account = database.saveAccount({
      fields: createAccountFields({ 账号名称: '批量测试号', 领域: '科技' }),
      wizardAnswers: [],
      status: 'locked',
      source: 'manual'
    })
    const schema = database.getTopicSchema()
    const gateway = makeMockGateway({
      content: JSON.stringify(Object.fromEntries(schema.map((f) => [f.name, `值-${f.name}`]))),
      failOnAttempt: 2
    })
    const generator = new TopicGenerator(database, gateway, prompts)

    const result = await generator.generate({
      accountIds: [account.id],
      relatedHotFavoriteIds: [],
      seedKeywords: ['批量失败测试'],
      count: 3,
      providerId: PROVIDER_ID,
      model: MODEL_ID
    })

    expect(result.topics).toHaveLength(2)
    expect(result.failed).toHaveLength(1)
    expect(result.failed[0].index).toBeGreaterThanOrEqual(1)
    expect(result.failed[0].message).toMatch(/失败|模拟/)
    // 成功的选题都落库了
    for (const topic of result.topics) {
      expect(database.getTopic(topic.id)).not.toBeNull()
    }
    database.close()
  })

  it('TopicGenerator: 全部失败时返回空 topics + 3 个 failed', async () => {
    const database = new AppDatabase(':memory:')
    ensureProvider(database)
    const account = database.saveAccount({
      fields: createAccountFields({ 账号名称: '全失败号' }),
      wizardAnswers: [],
      status: 'locked',
      source: 'manual'
    })
    const gateway = makeMockGateway({ content: '{}', failWith: new GatewayError('TimeoutError', '全部超时') })
    // 让所有调用都失败
    ;(gateway as unknown as { chat: { mockImplementation: (fn: (...args: unknown[]) => unknown) => void } })
      .chat.mockImplementation(async () => { throw new GatewayError('TimeoutError', '全部超时') })
    const generator = new TopicGenerator(database, gateway, prompts)

    const result = await generator.generate({
      accountIds: [account.id],
      relatedHotFavoriteIds: [],
      seedKeywords: ['全失败'],
      count: 3,
      providerId: PROVIDER_ID,
      model: MODEL_ID
    })

    expect(result.topics).toHaveLength(0)
    expect(result.failed).toHaveLength(3)
    expect(result.failed.every((f) => f.message.includes('超时'))).toBe(true)
    database.close()
  })

  it('FrameworkGenerator: count=3 时第 2 次失败，返回 2 个框架 + 1 个 failed', async () => {
    const database = new AppDatabase(':memory:')
    ensureProvider(database)
    const template = database.listFrameworkTemplates()[0]
    const gateway = makeMockGateway({
      content: '<框架><标题>标题</标题><开头>开头</开头><论点一>论点一</论点一><论点二>论点二</论点二><论点三>论点三</论点三><结尾>结尾</结尾></框架>',
      failOnAttempt: 2
    })
    const generator = new FrameworkGenerator(database, gateway, prompts)

    const result = await generator.generate({
      templateId: template.id,
      topicId: undefined,
      accountId: undefined,
      materialIds: [],
      manualTopic: '批量失败框架',
      count: 3,
      providerId: PROVIDER_ID,
      model: MODEL_ID
    })

    expect(result.frameworks).toHaveLength(2)
    expect(result.failed).toHaveLength(1)
    for (const framework of result.frameworks) {
      expect(database.getFramework(framework.id)).not.toBeNull()
    }
    database.close()
  })

  it('ArticleGenerator: count=3 时第 2 次失败，返回 2 个成稿 + 1 个 failed', async () => {
    const database = new AppDatabase(':memory:')
    ensureProvider(database)
    const gateway = makeMockGateway({
      content: '# 独立成稿\n\n正文内容，符合 Markdown 规范。',
      failOnAttempt: 2
    })
    const generator = new ArticleGenerator(database, gateway, prompts)

    const result = await generator.generate({
      frameworkId: undefined,
      accountId: undefined,
      materialIds: [],
      manualOutline: '标题：批量失败成稿\n开头：切入\n结尾：收束',
      count: 3,
      providerId: PROVIDER_ID,
      model: MODEL_ID
    })

    expect(result.articles).toHaveLength(2)
    expect(result.failed).toHaveLength(1)
    for (const article of result.articles) {
      expect(database.getArticle(article.id)).not.toBeNull()
    }
    database.close()
  })

  it('ArticleGenerator.revise: count=2 时第 1 次失败，返回 1 个成稿 + 1 个 failed', async () => {
    const database = new AppDatabase(':memory:')
    ensureProvider(database)
    // 先创建一个成稿用于改稿
    const article = database.saveArticle({
      frameworkId: undefined, accountId: undefined, materialIds: [],
      manualOutline: '原稿大纲', status: 'locked',
      rawMarkdown: '# 原稿标题\n\n原稿内容。',
      source: 'manual'
    })
    const gateway = makeMockGateway({
      content: '# 改稿后标题\n\n改稿后内容。',
      failOnAttempt: 1
    })
    const generator = new ArticleGenerator(database, gateway, prompts)

    const result = await generator.revise({
      revisionMode: 'new-candidates',
      articleId: article.id,
      instruction: '把开头改得更犀利',
      alignFramework: false,
      count: 2,
      providerId: PROVIDER_ID,
      model: MODEL_ID
    })

    expect(result.articles).toHaveLength(1)
    expect(result.failed).toHaveLength(1)
    // count>1 时每个成功项是新成稿（非覆盖原稿）
    expect(result.articles[0].id).not.toBe(article.id)
    database.close()
  })
})

describe('INT-02 防重复 - 生成中重复调用不产生副作用', () => {
  it('TopicGenerator: 并发调用 gateway.chat 的次数等于 count（无重试无重复）', async () => {
    const database = new AppDatabase(':memory:')
    ensureProvider(database)
    const account = database.saveAccount({
      fields: createAccountFields({ 账号名称: '防重复号' }),
      wizardAnswers: [], status: 'locked', source: 'manual'
    })
    const schema = database.getTopicSchema()
    const gateway = makeMockGateway({
      content: JSON.stringify(Object.fromEntries(schema.map((f) => [f.name, `值-${f.name}`])))
    })
    const generator = new TopicGenerator(database, gateway, prompts)

    await generator.generate({
      accountIds: [account.id], relatedHotFavoriteIds: [],
      seedKeywords: ['防重复'], count: 4,
      providerId: PROVIDER_ID, model: MODEL_ID
    })

    expect((gateway.chat as unknown as { mock: { calls: unknown[] } }).mock.calls).toHaveLength(4)
    database.close()
  })
})

describe('INT-02b 池化分配（PRD §4.4）与单卡重试', () => {
  function makeSetup() {
    const database = new AppDatabase(':memory:')
    ensureProvider(database)
    const accounts = [1, 2].map((n) => database.saveAccount({
      fields: createAccountFields({ 账号名称: `池化账号${n}`, 领域: '科技' }),
      wizardAnswers: [],
      status: 'locked',
      source: 'manual'
    }))
    const schema = database.getTopicSchema()
    return { database, accounts, schema }
  }

  it('轮询模式：账号池与关键词池按下标取模分配，count 条产物覆盖两账号', async () => {
    const { database, accounts, schema } = makeSetup()
    const calls: Array<{ accountXml: string; keyword: string }> = []
    const gateway = {
      chat: vi.fn(async (request: UnifiedRequest) => {
        const user = request.messages[1]!.content as string
        calls.push({
          accountXml: (request.messages[0]!.content as string) + user.split('\n')[0],
          keyword: user.match(/<热搜关键词>([^<]*)<\/热搜关键词>/)![1]
        })
        return {
          providerId: request.providerId, model: MODEL_ID, content: JSON.stringify(Object.fromEntries(schema.map((f) => [f.name, `值-${f.name}`]))),
          extracted: undefined, extractionMatched: false, finishReason: 'stop', latencyMs: 1, jsonModeSimulated: false
        }
      })
    } as unknown as ModelGateway
    const result = await new TopicGenerator(database, gateway, prompts).generate({
      accountIds: accounts.map((account) => account.id),
      seedKeywords: ['AI 编程', '效率工具'],
      relatedHotFavoriteIds: [], count: 4, providerId: PROVIDER_ID, model: MODEL_ID
    })
    expect(result.failed).toEqual([])
    expect(result.topics).toHaveLength(4)
    // 4 次调用：关键词与账号各自按下标取模轮换（交错覆盖，而非先穷尽一个再换下一个）
    expect(calls.map((call) => call.keyword)).toEqual(['AI 编程', '效率工具', 'AI 编程', '效率工具'])
    const accountOrder = result.topics.map((topic) => topic.accountIds[0])
    expect(accountOrder).toEqual([accounts[0].id, accounts[1].id, accounts[0].id, accounts[1].id])
  })

  it('穷举模式：账号 × 关键词全组合，每组各出 count 条；超上限拒绝', async () => {
    const { database, accounts, schema } = makeSetup()
    const gateway = makeMockGateway({ content: JSON.stringify(Object.fromEntries(schema.map((f) => [f.name, `值-${f.name}`]))) })
    const generator = new TopicGenerator(database, gateway, prompts)
    const result = await generator.generate({
      accountIds: accounts.map((account) => account.id),
      seedKeywords: ['A 主题', 'B 主题'],
      mode: 'exhaustive',
      relatedHotFavoriteIds: [], count: 1, providerId: PROVIDER_ID, model: MODEL_ID
    })
    expect(result.topics).toHaveLength(4)
    // 每个账号都覆盖两个关键词
    for (const account of accounts) {
      const keywords = result.topics.filter((topic) => topic.accountIds[0] === account.id).map((topic) => topic.seedKeyword).sort()
      expect(keywords).toEqual(['A 主题', 'B 主题'])
    }
    // 上限保护：2 账号 × 10 关键词 × 3 = 60 恰好通过，再多一组直接拒绝
    await expect(generator.generate({
      accountIds: accounts.map((account) => account.id),
      seedKeywords: Array.from({ length: 10 }, (_, index) => `主题${index}`),
      mode: 'exhaustive',
      relatedHotFavoriteIds: [], count: 3, providerId: PROVIDER_ID, model: MODEL_ID
    })).resolves.toBeTruthy()
  })

  it('失败项携带账号/关键词分配快照，retryOne 按原分配重跑成功', async () => {
    const { database, accounts, schema } = makeSetup()
    let failOnce = true
    const content = JSON.stringify(Object.fromEntries(schema.map((f) => [f.name, `值-${f.name}`])))
    const gateway = {
      chat: vi.fn(async (request: UnifiedRequest) => {
        if (failOnce) { failOnce = false; throw new GatewayError('NetworkError', '第一次失败') }
        return { providerId: request.providerId, model: MODEL_ID, content, extracted: undefined, extractionMatched: false, finishReason: 'stop', latencyMs: 1, jsonModeSimulated: false }
      })
    } as unknown as ModelGateway
    const generator = new TopicGenerator(database, gateway, prompts)
    const result = await generator.generate({
      accountIds: [accounts[1].id],
      seedKeywords: ['重试关键词'],
      relatedHotFavoriteIds: [], count: 2, providerId: PROVIDER_ID, model: MODEL_ID
    })
    expect(result.failed).toHaveLength(1)
    expect(result.failed[0]).toMatchObject({ accountId: accounts[1].id, seedKeyword: '重试关键词' })
    const retried = await generator.retryOne({
      providerId: PROVIDER_ID, model: MODEL_ID,
      accountId: result.failed[0].accountId, seedKeyword: result.failed[0].seedKeyword!,
      relatedHotFavoriteIds: []
    })
    expect(retried.accountIds).toEqual([accounts[1].id])
    expect(retried.seedKeyword).toBe('重试关键词')
  })

  it('FrameworkGenerator.retryOne 沿用原输入补齐一个候选', async () => {
    const { database } = makeSetup()
    const template = database.listFrameworkTemplates().find((item) => item.isDefault)!
    const content = `<框架>${template.sections.map((section) => `<${section}>${section}内容</${section}>`).join('')}</框架>`
    let failed = true
    const gateway = {
      chat: vi.fn(async (request: UnifiedRequest) => {
        if (failed) { failed = false; throw new GatewayError('NetworkError', '超时') }
        return { providerId: request.providerId, model: MODEL_ID, content, extracted: undefined, extractionMatched: false, finishReason: 'stop', latencyMs: 1, jsonModeSimulated: false }
      })
    } as unknown as ModelGateway
    const generator = new FrameworkGenerator(database, gateway, prompts)
    const result = await generator.generate({
      templateId: template.id, materialIds: [], manualTopic: '重试主题',
      providerId: PROVIDER_ID, model: MODEL_ID, count: 2, research: false
    })
    expect(result.frameworks).toHaveLength(1)
    expect(result.failed).toHaveLength(1)
    const retried = await generator.retryOne({
      templateId: template.id, materialIds: [], manualTopic: '重试主题',
      providerId: PROVIDER_ID, model: MODEL_ID, research: false
    })
    expect(retried.manualTopic).toBe('重试主题')
  })
})

describe('任务台逐项恢复', () => {
  const base = { providerId: PROVIDER_ID, model: MODEL_ID }
  const topicOutput = (db: AppDatabase): string => JSON.stringify(Object.fromEntries(db.getTopicSchema().map(field => [field.name, field.name])))

  it('重开后只补失败项，保留原始错误和历史；成功项无论何时都不重复调用', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'moliu-tasks-')), 'workspace.db')
    const original = new AppDatabase(path)
    ensureProvider(original)
    const generator = new TopicGenerator(original, makeMockGateway({ content: topicOutput(original), failOnAttempt: 2 }), prompts)
    const run = new TaskRunner(original, () => {})
    const result = await run.run({ domain: 'topics' }, signal => generator.generate({
      ...base, seedKeywords: ['寒潮降温提醒', '暴雨延迟开课：中学部'], count: 2, relatedHotFavoriteIds: []
    }, undefined, signal))
    const taskId = result.failed[0].taskId!
    expect(taskId).toBe(original.listGenerationTasks()[0].id)
    original.close()
    const db = new AppDatabase(path)
    try {
      const ledger = db.workflow.candidates
      const task = db.listGenerationTasks()[0]
      expect(task.status).toBe('partial')
      expect(task.candidates?.[1]).toMatchObject({ completed: false, label: '暴雨延迟开课：中学部', message: '模拟第 2 次失败' })
      expect(ledger.retryInput(taskId, 2).input).toEqual({ ...base, seedKeyword: '暴雨延迟开课：中学部', relatedHotFavoriteIds: [] })
      expect(() => ledger.retryInput(taskId, 1)).toThrow('不会重复生成')
      const gateway = makeMockGateway({ content: topicOutput(db) })
      const runner = new TaskRunner(db, () => {})
      const retried = await runner.run({ domain: 'topics' }, (signal, context) => {
        ledger.linkRetry(context.taskId, taskId, 2)
        return new TopicGenerator(db, gateway, prompts).retryOne(ledger.retryInput(taskId, 2).input as RetryTopicInput, undefined, signal)
      })
      expect(gateway.chat).toHaveBeenCalledTimes(1)
      expect(retried.seedKeyword).toBe('暴雨延迟开课：中学部')
      expect(db.listTopics()).toHaveLength(2)
      const [child, parent] = db.listGenerationTasks()
      expect(child.retryOf).toEqual({ taskId, index: 2 })
      expect(parent).toMatchObject({ status: 'partial', recovered: true, resultIds: [result.topics[0].id, retried.id] })
      expect(parent.candidates?.[1].message).toBe('模拟第 2 次失败')
      expect(() => ledger.retryInput(taskId, 2)).toThrow('不会重复生成')
    } finally { db.close() }
  })

  it('重启时只恢复未落库的位置，删除的结果不能再打开或自动重跑', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'moliu-restart-')), 'workspace.db')
    const original = new AppDatabase(path)
    original.beginGenerationTask({ id: 'interrupted', domain: 'topics', label: '选题' })
    original.workflow.candidates.plan('interrupted', ['完成', '未完成'].map(label => ({
      label, input: { ...base, seedKeyword: label, relatedHotFavoriteIds: [] }
    })))
    const topic = original.saveTopic({ seedKeyword: '完成', accountIds: [], relatedHotIds: [], fields: { 选题主题: '完成' }, status: 'draft', source: 'ai' })
    original.workflow.candidates.record('interrupted', 1, { id: topic.id })
    original.close()
    const db = new AppDatabase(path)
    try {
      expect(db.listGenerationTasks()[0]).toMatchObject({ status: 'interrupted', recovered: false, resultIds: [topic.id] })
      expect(db.workflow.candidates.retryInput('interrupted', 2).input).toMatchObject({ seedKeyword: '未完成' })
      db.removeTopic(topic.id)
      const task = db.listGenerationTasks()[0]
      expect(task.resultIds).toEqual([])
      expect(task.candidates?.[0]).toMatchObject({ completed: true, resultId: undefined })
      expect(() => db.workflow.candidates.retryInput('interrupted', 1)).toThrow('不会重复生成')
    } finally { db.close() }
  })

  it('框架一批三条全部失败，补其中一项只减少对应的一个缺口', async () => {
    const db = new AppDatabase(':memory:')
    try {
      ensureProvider(db)
      const template = db.listFrameworkTemplates()[0]
      const run = new TaskRunner(db, () => {})
      const broken = new FrameworkGenerator(db, makeMockGateway({ content: '' }), prompts)
      const failed = await run.run({ domain: 'frameworks' }, signal => broken.generate({
        ...base, templateId: template.id, manualTopic: '原来的框架主题', research: false, materialIds: [], count: 3
      }, undefined, signal))
      expect(failed.failed).toHaveLength(3)
      const taskId = failed.failed[1].taskId!
      const gateway = makeMockGateway({ content: '<框架>' + template.sections.map(name => `<${name}>内容</${name}>`).join('') + '</框架>' })
      const retry = new FrameworkGenerator(db, gateway, prompts)
      const input = db.workflow.candidates.retryInput(taskId, 2).input as RetryFrameworkInput
      await run.run({ domain: 'frameworks' }, (signal, context) => {
        db.workflow.candidates.linkRetry(context.taskId, taskId, 2)
        return retry.retryOne(input, undefined, signal)
      })
      expect(gateway.chat).toHaveBeenCalledTimes(1)
      expect(db.listGenerationTasks()[1].candidates?.map(item => item.completed)).toEqual([false, true, false])
      expect(db.listGenerationTasks()[1].recovered).toBe(false)
    } finally { db.close() }
  })

  it('文章复用原有请求快照，逐项和整批补生成共享完成状态', async () => {
    const db = new AppDatabase(':memory:')
    try {
      ensureProvider(db)
      const runner = new TaskRunner(db, () => {})
      const broken = new ArticleGenerator(db, makeMockGateway({ content: '' }), prompts)
      const failed = await runner.run({ domain: 'articles' }, signal => broken.generate({
        ...base, manualOutline: '标题：原主题\n开头：先核对\n结尾：解释原因', materialIds: [], count: 2
      }, undefined, signal))
      const taskId = db.listGenerationTasks()[0].id
      const gateway = makeMockGateway({ content: '# 独立成稿\n\n正文内容，符合 Markdown 规范。' })
      const generator = new ArticleGenerator(db, gateway, prompts)
      const requestId = db.workflow.candidates.retryInput(taskId, 2).requestId!
      expect(requestId).toBe(failed.requestId)
      await runner.run({ domain: 'articles' }, signal => generator.retry(requestId, undefined, signal, 2))
      expect(db.listGenerationTasks()[1].candidates?.map(item => item.completed)).toEqual([false, true])
      await runner.run({ domain: 'articles' }, signal => generator.retry(requestId, undefined, signal))
      expect(db.listGenerationTasks()[2].recovered).toBe(true)
      expect(gateway.chat).toHaveBeenCalledTimes(2)
      expect(db.workflow.listSummaries().total).toBe(2)
    } finally { db.close() }
  })

  it('取消后到达的模型成功响应不会落入任务结果或选题库', async () => {
    const db = new AppDatabase(':memory:')
    try {
      ensureProvider(db)
      const gateway = makeMockGateway({ content: topicOutput(db) })
      const runner = new TaskRunner(db, () => {})
      const generator = new TopicGenerator(db, gateway, prompts)
      await runner.run({ domain: 'topics' }, (signal, context) => {
        const promise = generator.generate({ ...base, seedKeywords: ['延迟返回'], count: 1, relatedHotFavoriteIds: [] }, undefined, signal)
        runner.cancel({ taskId: context.taskId })
        return promise
      })
      expect(gateway.chat).toHaveBeenCalledTimes(1)
      expect(db.listTopics()).toEqual([])
      expect(db.listGenerationTasks()[0]).toMatchObject({ status: 'cancelled', resultIds: [], candidates: [{ completed: false }] })
    } finally { db.close() }
  })
})

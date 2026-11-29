import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppDatabase } from '../src/main/database.js'
import { GatewayError, isCancelledError } from '../src/main/gateway/types.js'
import { cancelAllGenerations, GenerationConflictError, hasActiveGenerations } from '../src/main/services/generation-registry.js'
import { currentTaskContext, TaskRunner } from '../src/main/services/task-runner.js'
import type { GenerationEvent } from '../src/shared/contracts.js'

const databases: AppDatabase[] = []
afterEach(() => {
  cancelAllGenerations()
  while (databases.length) databases.pop()!.close()
  vi.restoreAllMocks()
})

function setup(broadcastImpl?: (channel: string, payload: unknown) => void) {
  const db = new AppDatabase(':memory:')
  databases.push(db)
  const events: GenerationEvent[] = []
  const broadcast = vi.fn((channel: string, payload: unknown) => {
    if (broadcastImpl) broadcastImpl(channel, payload)
    if (channel === 'generation:events') events.push(payload as GenerationEvent)
  })
  return { db, runner: new TaskRunner(db, broadcast), events, broadcast }
}

const waitForAbort = (signal: AbortSignal): Promise<never> => new Promise((_, reject) => {
  signal.addEventListener('abort', () => reject(new GatewayError('CancelledError', '已取消本次生成')), { once: true })
})
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

describe('Task_Runner ledger and events (Req 6.3, 6.4)', () => {
  it('records a successful run, saves results, broadcasts started/done and releases the lock', async () => {
    const { db, runner, events, broadcast } = setup()
    const result = await runner.run({ domain: 'articles' }, async () => ({ articles: [{ id: 'a1' }], failed: [] }))
    expect(result.articles[0].id).toBe('a1')
    const task = db.listGenerationTasks()[0]
    expect(task).toMatchObject({ domain: 'articles', status: 'succeeded', detail: '完成 1 项', articleId: 'a1', resultIds: ['a1'] })
    expect(events.map((event) => event.status)).toEqual(['started', 'done'])
    expect(events[1]).toMatchObject({ id: task.id, domain: 'articles', outcome: 'succeeded' })
    expect(broadcast).toHaveBeenCalledWith('generation:events', expect.anything())
    expect(hasActiveGenerations()).toBe(false)
  })

  it('returns a result classified as failed without throwing and reports status failed', async () => {
    const { db, runner, events } = setup()
    const result = await runner.run({ domain: 'layouts' }, async () => ({ plan: { blocks: [] }, extractionMatched: false }))
    expect(result.extractionMatched).toBe(false)
    expect(db.listGenerationTasks()[0]).toMatchObject({ status: 'failed', detail: '模型未输出约定的排版方案' })
    expect(events.at(-1)).toMatchObject({ status: 'failed', outcome: 'failed' })
  })

  it('discards the ledger row for configuration errors but still broadcasts the failure', async () => {
    const { db, runner, events } = setup()
    await expect(runner.run({ domain: 'topics' }, async () => { throw new GatewayError('ProviderConfigError', '供应商未配置') })).rejects.toThrow('供应商未配置')
    expect(db.listGenerationTasks()).toHaveLength(0)
    expect(events.at(-1)).toMatchObject({ status: 'failed', outcome: 'failed', message: '供应商未配置' })
    expect(hasActiveGenerations()).toBe(false)
  })

  it('records ordinary failures and rethrows them', async () => {
    const { db, runner, events } = setup()
    await expect(runner.run({ domain: 'reviews' }, async () => { throw new Error('模型崩了') })).rejects.toThrow('模型崩了')
    expect(db.listGenerationTasks()[0]).toMatchObject({ status: 'failed', detail: '模型崩了' })
    expect(events.at(-1)).toMatchObject({ status: 'failed', outcome: 'failed' })
  })
})

describe('Task_Runner cancellation (Req 6.6)', () => {
  it('cancels by domain and records cancelled', async () => {
    const { db, runner, events } = setup()
    const running = runner.run({ domain: 'articles' }, (signal) => waitForAbort(signal)).catch((error: unknown) => error)
    await tick()
    expect(runner.activeDomains()).toContain('articles')
    expect(runner.cancel({ domain: 'articles' })).toBe(true)
    expect(isCancelledError(await running)).toBe(true)
    expect(db.listGenerationTasks()[0].status).toBe('cancelled')
    expect(events.at(-1)).toMatchObject({ status: 'failed', outcome: 'cancelled' })
    expect(runner.hasActive()).toBe(false)
  })

  it('cancels a single task by id without touching others in the same domain', async () => {
    const { runner } = setup()
    let firstId = ''
    const first = runner.run({ domain: 'articles', lockKey: 'article:a' }, (signal, context) => { firstId = context.taskId; return waitForAbort(signal) }).catch((error: unknown) => error)
    let secondSignal: AbortSignal | undefined
    const second = runner.run({ domain: 'articles', lockKey: 'article:b' }, (signal) => { secondSignal = signal; return waitForAbort(signal) }).catch((error: unknown) => error)
    await tick()
    expect(runner.cancel({ taskId: firstId })).toBe(true)
    expect(isCancelledError(await first)).toBe(true)
    expect(secondSignal?.aborted).toBe(false)
    runner.cancel({ domain: 'articles' })
    await second
  })
})

describe('Task_Runner locks and resilience (Req 6.7, 7.8)', () => {
  it('rejects a conflicting run before creating a ledger row', async () => {
    const { db, runner } = setup()
    const first = runner.run({ domain: 'articles' }, (signal) => waitForAbort(signal)).catch(() => undefined)
    await tick()
    await expect(runner.run({ domain: 'articles' }, async () => 'never')).rejects.toBeInstanceOf(GenerationConflictError)
    expect(db.listGenerationTasks()).toHaveLength(1)
    runner.cancel({ domain: 'articles' })
    await first
  })

  it('runs different lock keys in parallel through the same runner', async () => {
    const { runner, events } = setup()
    const a = runner.run({ domain: 'articles', lockKey: 'article:a' }, (signal) => waitForAbort(signal)).catch(() => undefined)
    const b = runner.run({ domain: 'articles', lockKey: 'article:b' }, (signal) => waitForAbort(signal)).catch(() => undefined)
    await tick()
    expect(events.filter((event) => event.status === 'started')).toHaveLength(2)
    runner.cancel({ domain: 'articles' })
    await Promise.all([a, b])
  })

  it('releases the lock when registering the ledger row fails before the task starts', async () => {
    const { db, runner } = setup()
    const spy = vi.spyOn(db, 'beginGenerationTask').mockImplementationOnce(() => { throw new Error('磁盘已满') })
    await expect(runner.run({ domain: 'frameworks' }, async () => 'never')).rejects.toThrow('磁盘已满')
    expect(hasActiveGenerations()).toBe(false)
    spy.mockRestore()
    await expect(runner.run({ domain: 'frameworks' }, async () => ({ frameworks: [] }))).resolves.toBeTruthy()
  })

  it('keeps running when broadcasting fails', async () => {
    const { db, runner } = setup(() => { throw new Error('窗口已销毁') })
    await expect(runner.run({ domain: 'topics' }, async () => ({ topics: [{ id: 't1' }], failed: [] }))).resolves.toBeTruthy()
    expect(db.listGenerationTasks()[0].status).toBe('succeeded')
  })

  it('exposes the task context inside the task and nothing outside it', async () => {
    const { runner } = setup()
    expect(currentTaskContext()).toBeUndefined()
    let seen: ReturnType<typeof currentTaskContext>
    await runner.run({ domain: 'articles', origin: 'ui' }, async () => {
      await tick()
      seen = currentTaskContext()
      return {}
    })
    expect(seen).toMatchObject({ domain: 'articles', origin: 'ui' })
    expect(seen?.taskId).toBeTruthy()
    expect(currentTaskContext()).toBeUndefined()
    let backgroundOrigin: string | undefined
    await runner.run({ domain: 'articles' }, async () => { backgroundOrigin = currentTaskContext()?.origin; return {} })
    expect(backgroundOrigin).toBe('background')
  })
})
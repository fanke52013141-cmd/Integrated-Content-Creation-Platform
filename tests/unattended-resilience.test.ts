import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ BrowserWindow: vi.fn() }))

import { AppDatabase } from '../src/main/database.js'
import { LayoutRenderChecker, type MeasureWindowLike } from '../src/main/services/layout-render-check.js'
import { TaskRunner } from '../src/main/services/task-runner.js'
import { cancelAllGenerations } from '../src/main/services/generation-registry.js'

function makeFakeWindow(options: {
  onExec?: (code: string, callIndex: number) => Promise<unknown>
  onLoad?: () => Promise<void>
} = {}) {
  let destroyed = false
  let calls = 0
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>()
  const win: MeasureWindowLike & {
    destroyMock: ReturnType<typeof vi.fn<() => void>>
    emitWebContents: (event: string) => void
  } = {
    isDestroyed: () => destroyed,
    destroyMock: vi.fn(() => { destroyed = true }),
    destroy() { this.destroyMock() },
    loadURL: vi.fn(async () => { await options.onLoad?.() }),
    webContents: {
      executeJavaScript: vi.fn(async (code: string) => {
        calls += 1
        if (options.onExec) return options.onExec(code, calls)
        return calls % 3 === 0 ? [] : undefined
      }),
      on(event: string, listener: (...args: unknown[]) => void) {
        const list = listeners.get(event) ?? []
        list.push(listener)
        listeners.set(event, list)
      }
    },
    emitWebContents(event: string) {
      for (const listener of listeners.get(event) ?? []) listener()
    }
  }
  return win
}

const databases: AppDatabase[] = []

afterEach(() => {
  cancelAllGenerations()
  for (const db of databases.splice(0)) {
    try { db.close() } catch { /* ignore */ }
  }
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('LayoutRenderChecker 无人值守兜底 (Req 17.4–17.7)', () => {
  it('多个检测请求严格串行执行，不并发踩踏测量窗口（Req 17.4）', async () => {
    let active = 0
    let maxActive = 0
    const order: string[] = []
    let releaseFirst!: () => void

    const win = makeFakeWindow({
      onExec: async (_code, callIndex) => {
        active += 1
        maxActive = Math.max(maxActive, active)
        try {
          if (callIndex === 1) {
            order.push('first-start')
            await new Promise<void>((resolve) => { releaseFirst = resolve })
            order.push('first-end')
          } else if (callIndex === 4) {
            order.push('second-start')
          }
          if (callIndex === 3) return [{ message: '问题 A' }]
          if (callIndex === 6) return [{ message: '问题 B' }]
          return undefined
        } finally {
          active -= 1
        }
      }
    })

    const checker = new LayoutRenderChecker({ createWindow: () => win, timeoutMs: 5_000 })
    const p1 = checker.check('<p>1</p>')
    const p2 = checker.check('<p>2</p>')
    await new Promise((resolve) => setTimeout(resolve, 15))
    expect(order).toEqual(['first-start'])
    releaseFirst()
    const [r1, r2] = await Promise.all([p1, p2])
    expect(maxActive).toBe(1)
    expect(order).toEqual(['first-start', 'first-end', 'second-start'])
    expect(r1).toEqual([{ message: '问题 A' }])
    expect(r2).toEqual([{ message: '问题 B' }])
  })

  it('单次检测超时后结束并销毁卡死窗口，后续检测自动重建窗口并正常返回（Req 17.5, 17.6）', async () => {
    const windows: Array<ReturnType<typeof makeFakeWindow>> = []
    const createWindow = vi.fn(() => {
      const idx = windows.length
      const win = makeFakeWindow({
        onExec: async (_code, callIndex) => {
          if (idx === 0) return new Promise(() => {}) // 第一次永不返回，模拟渲染卡死
          return callIndex === 3 ? [{ message: '溢出' }] : undefined
        }
      })
      windows.push(win)
      return win
    })

    const checker = new LayoutRenderChecker({ createWindow, timeoutMs: 30 })
    await expect(checker.check('<p>hang</p>')).rejects.toThrow('渲染检测超时')
    expect(windows[0].destroyMock).toHaveBeenCalledTimes(1)

    // 队列已释放，下一次检测重建窗口并正常返回问题列表
    const issues = await checker.check('<p>ok</p>')
    expect(createWindow).toHaveBeenCalledTimes(2)
    expect(issues).toEqual([{ message: '溢出' }])
  })

  it('测量窗口被销毁或上次加载失败时，下次检测自动重建窗口（Req 17.6）', async () => {
    const windows: Array<ReturnType<typeof makeFakeWindow>> = []
    let failFirstLoad = true
    const createWindow = vi.fn(() => {
      const win = makeFakeWindow({
        onLoad: async () => {
          if (failFirstLoad) {
            failFirstLoad = false
            throw new Error('load failed')
          }
        }
      })
      windows.push(win)
      return win
    })

    const checker = new LayoutRenderChecker({ createWindow, timeoutMs: 5_000 })
    // 1. 首次 loadURL 失败后销毁，再次检测重建成功
    await expect(checker.check('<p>1</p>')).rejects.toThrow('load failed')
    expect(await checker.check('<p>2</p>')).toEqual([])
    expect(createWindow).toHaveBeenCalledTimes(2)

    // 2. 窗口意外销毁后，下次检测重建
    windows[1].destroy()
    expect(await checker.check('<p>3</p>')).toEqual([])
    expect(createWindow).toHaveBeenCalledTimes(3)

    // 3. webContents 报告 did-fail-load 后，下次检测重建
    windows[2].emitWebContents('did-fail-load')
    expect(await checker.check('<p>4</p>')).toEqual([])
    expect(createWindow).toHaveBeenCalledTimes(4)
  })
})

describe('TaskRunner.failTask 进程级异常归属 (Req 17.3)', () => {
  it('将正在运行的任务标记为 failed（非 cancelled）并释放锁与槽位', async () => {
    const db = new AppDatabase(':memory:')
    databases.push(db)
    const runner = new TaskRunner(db, () => {})

    let taskId!: string
    const running = runner.run(
      { domain: 'articles', lockKey: 'article:u1', origin: 'background' },
      (_signal, ctx) => {
        taskId = ctx.taskId
        return new Promise<string>(() => {})
      }
    )
    const settled = running.catch((error) => error)
    await new Promise((resolve) => setTimeout(resolve, 10))

    expect(runner.failTask(taskId, new Error('未捕获的后台异常'))).toBe(true)
    const err = await settled
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toBe('未捕获的后台异常')

    const ledger = db.listGenerationTasks(10).find((item) => item.id === taskId)
    expect(ledger?.status).toBe('failed')
    expect(ledger?.detail).toContain('未捕获的后台异常')

    // 锁与槽位已释放，同 lockKey 可以立即重新运行
    await expect(
      runner.run({ domain: 'articles', lockKey: 'article:u1', origin: 'background' }, async () => 'recovered')
    ).resolves.toBe('recovered')
  })
})

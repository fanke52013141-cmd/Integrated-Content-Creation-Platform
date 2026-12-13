import { AsyncLocalStorage } from 'node:async_hooks'
import { GatewayError } from '../gateway/types.js'
import { GENERATION_DOMAIN_LABELS, type GenerationDomain, type GenerationEvent } from '../../shared/contracts.js'
import type { AppDatabase } from '../database.js'
import { writeMainLog } from '../main-log.js'
import { generationOutcome } from './generation-outcome.js'
import type { OperationGate } from './operation-gate.js'
import {
  acquireGeneration,
  activeGenerationDomains,
  cancelGeneration,
  cancelGenerationTask,
  hasActiveGenerations,
  type GenerationCategory
} from './generation-registry.js'

/** 向应用窗口广播事件；实现方负责跳过已销毁的窗口 */
export type Broadcaster = (channel: string, payload: unknown) => void

/** 任务来源：界面经 IPC 发起，或主进程（例如一键流水线）直接发起 */
export type TaskOrigin = 'ui' | 'background'

export interface TaskRunSpec {
  domain: GenerationDomain
  /** 互斥范围；缺省为 domain，与界面现有的「同模块互斥」一致 */
  lockKey?: string
  /** 占用的并发槽位类别；缺省为文本类 */
  category?: GenerationCategory
  /** 任务台账与冲突提示中的名称；缺省为模块名 */
  label?: string
  taskId?: string
  /** 缺省为 background；IPC 入口传 ui */
  origin?: TaskOrigin
}

export interface TaskContext {
  taskId: string
  domain: GenerationDomain
  origin: TaskOrigin
  signal: AbortSignal
}

const taskContextStore = new AsyncLocalStorage<TaskContext>()

/** 当前异步调用链所属的任务；不在任务内时为 undefined（供模型网关按任务统计用量、区分来源） */
export function currentTaskContext(): TaskContext | undefined {
  return taskContextStore.getStore()
}

/** 只关联本模块的任务，避免在别的模块内部调用生成器时挂错批次。 */
export function currentGenerationId(domain: GenerationDomain): string | undefined {
  const task = currentTaskContext()
  return task?.domain === domain ? task.taskId : undefined
}

/**
 * 主进程任务执行器（Task_Runner，Req 6）：不依赖 IPC 请求对象。
 * 一次运行 = 申请锁与槽位 → 登记任务台账 → 广播 started → 执行 → 归类结果写回台账 → 广播 done/failed → 释放锁与槽位。
 * 界面发起的任务与主进程直接发起的后台任务走同一条路径，共用锁、槽位、台账与事件。
 */
export class TaskRunner {
  private readonly runningTasks = new Set<Promise<unknown>>()
  private readonly activeFailers = new Map<string, (error: unknown) => void>()

  constructor(
    private readonly database: AppDatabase,
    private readonly broadcast: Broadcaster,
    private readonly operationGate?: OperationGate
  ) {}

  async run<T>(spec: TaskRunSpec, task: (signal: AbortSignal, context: TaskContext) => Promise<T>): Promise<T> {
    const execute = async (): Promise<T> => {
      // 锁键冲突在这里立即抛出 GenerationConflictError；槽位已满时排队，排队中被取消抛 CancelledError。
      // 两种情况都没有登记台账，也没有占用任何资源。
      const lease = await acquireGeneration(spec)
      const { taskId, domain } = lease
      const context: TaskContext = { taskId, domain, origin: spec.origin ?? 'background', signal: lease.signal }
      let registered = false
      let externalFailed = false
      let triggerExternalFailure!: (error: unknown) => void
      const externalFailure = new Promise<never>((_resolve, reject) => { triggerExternalFailure = reject })
      externalFailure.catch(() => undefined)
      this.activeFailers.set(taskId, (error) => {
        externalFailed = true
        triggerExternalFailure(error)
        cancelGenerationTask(taskId)
      })
      try {
        this.database.beginGenerationTask({ id: taskId, domain, label: spec.label || GENERATION_DOMAIN_LABELS[domain] })
        registered = true
        this.emit({ id: taskId, domain, status: 'started', at: new Date().toISOString() })
        const result = await Promise.race([
          taskContextStore.run(context, () => task(lease.signal, context)),
          externalFailure
        ])
        const outcome = generationOutcome(result, lease.signal.aborted)
        this.database.workflow.saveTaskResults(taskId, outcome.articleId, outcome.resultIds)
        this.database.finishGenerationTask(taskId, outcome.status, outcome.detail)
        this.emit({ id: taskId, domain, status: outcome.status === 'failed' ? 'failed' : 'done', outcome: outcome.status, retryOf: this.database.workflow.candidates.retryOf(taskId), message: outcome.detail, at: new Date().toISOString() })
        return result
      } catch (error) {
        if (registered) this.settleFailure(taskId, domain, error, !externalFailed && lease.signal.aborted)
        throw error
      } finally {
        this.activeFailers.delete(taskId)
        // 无论成功、失败、取消还是登记台账时就出错，锁与槽位都在这里释放（Req 7.8）
        lease.release()
      }
    }

    // 经 Operation_Gate 登记为非独占活动操作，使门闩能感知后台任务与界面任务，且在恢复期间阻止新任务开始（Req 14.1, 14.2）
    const promise = this.operationGate
      ? this.operationGate.run(execute, false, `task:${spec.domain}`)
      : execute()
    this.runningTasks.add(promise)
    try {
      return await promise
    } finally {
      this.runningTasks.delete(promise)
    }
  }

  /** 将进程级漏网异常归属到正在运行的任务：标记为 failed 并释放锁与槽位（Req 17.3） */
  failTask(taskId: string, error: unknown): boolean {
    const failer = this.activeFailers.get(taskId)
    if (!failer) return false
    failer(error)
    return true
  }

  /** 等待当前已进入 TaskRunner 的全部任务结束（无论成功、失败还是取消） */
  async waitForIdle(): Promise<void> {
    while (this.runningTasks.size > 0) {
      await Promise.allSettled([...this.runningTasks])
    }
  }

  /** 按任务或按模块取消；返回是否命中了运行中或排队中的任务 */
  cancel(by: { taskId?: string; domain?: GenerationDomain }): boolean {
    if (by.taskId) return cancelGenerationTask(by.taskId)
    if (by.domain) return cancelGeneration(by.domain)
    return false
  }

  activeDomains(): GenerationDomain[] {
    return activeGenerationDomains()
  }

  hasActive(): boolean {
    return hasActiveGenerations()
  }

  private settleFailure(taskId: string, domain: GenerationDomain, error: unknown, aborted: boolean): void {
    const message = error instanceof Error ? error.message : '生成失败'
    // 配置类失败（供应商、模型、能力未就绪）时模型从未运行：移除刚登记的任务行，
    // 台账只记录真实跑过的任务；失败提示照常广播，让用户立刻知道缺什么。
    const configError = error instanceof GatewayError && error.kind === 'ProviderConfigError'
    try {
      if (configError) this.database.discardGenerationTask(taskId)
      else this.database.finishGenerationTask(taskId, aborted ? 'cancelled' : 'failed', message)
    } catch (ledgerError) {
      writeMainLog('error', `任务台账收尾失败（${taskId}）：${ledgerError instanceof Error ? ledgerError.message : String(ledgerError)}`)
    }
    const outcome = configError ? 'failed' : aborted ? 'cancelled' : 'failed'
    this.emit({ id: taskId, domain, status: 'failed', outcome, message, at: new Date().toISOString() })
  }

  private emit(event: GenerationEvent): void {
    try {
      this.broadcast('generation:events', event)
    } catch (error) {
      writeMainLog('warn', `生成事件广播失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }
}
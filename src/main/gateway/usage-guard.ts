import { GatewayError } from './types.js'
import type { UsageLimitSettings } from '../repositories/settings-catalog.js'

export interface UsageLedger {
  aggregateModelUsage(filter: { since?: string; taskId?: string }): Array<{ providerId: string | null; model: string; promptTokens: number; completionTokens: number }>
}

export interface UsageCheckContext {
  /** 当前 Task_Runner 任务；不在任务内为空 */
  taskId?: string
  /** 任务来源：background 超限直接拒绝，ui 只提示需确认 */
  origin?: 'ui' | 'background'
}

export interface UsageVerdict {
  exceeded: boolean
  scope?: 'daily' | 'task'
  reason?: string
}

const OK: UsageVerdict = { exceeded: false }
export const USAGE_PAUSE_PREFIX = '因超出用量上限暂停'

/**
 * 用量上限（Usage_Guard，Req 10）：基于 model_calls 台账按 provider+model 聚合，
 * 乘文本参考单价估算金额；单价缺失的模型改用 token 上限判断。默认关闭即全放行。
 */
export class UsageGuard {
  constructor(
    private readonly ledger: UsageLedger,
    private readonly settings: () => UsageLimitSettings,
    private readonly now: () => Date = () => new Date()
  ) {}

  /** 出站前检查：只有后台任务超限才抛错；界面任务由 IPC 层用 willExceed 询问用户 */
  precheck(ctx?: UsageCheckContext): void {
    if (ctx?.origin !== 'background') return
    const verdict = this.willExceed(ctx)
    if (verdict.exceeded) throw new GatewayError('UsageLimitError', `${USAGE_PAUSE_PREFIX}：${verdict.reason}`)
  }

  /** 当前用量是否已达上限；关闭时恒为不超限 */
  willExceed(ctx?: UsageCheckContext): UsageVerdict {
    let config: UsageLimitSettings
    try {
      config = this.settings()
    } catch {
      return OK
    }
    if (!config.enabled) return OK
    const daily = this.evaluate(this.ledger.aggregateModelUsage({ since: this.startOfLocalDay().toISOString() }), config, config.dailyCapCny, config.dailyTokenCap)
    if (daily) return { exceeded: true, scope: 'daily', reason: `今日用量${daily}` }
    if (ctx?.taskId) {
      const task = this.evaluate(this.ledger.aggregateModelUsage({ taskId: ctx.taskId }), config, config.perTaskCapCny, config.perTaskTokenCap)
      if (task) return { exceeded: true, scope: 'task', reason: `本任务用量${task}` }
    }
    return OK
  }

  /** 返回超限描述；未超限返回 null */
  private evaluate(
    rows: ReturnType<UsageLedger['aggregateModelUsage']>,
    config: UsageLimitSettings,
    moneyCap: number | null,
    tokenCap: number | null
  ): string | null {
    let tokens = 0
    let cost = 0
    let costKnown = true
    for (const row of rows) {
      const used = row.promptTokens + row.completionTokens
      tokens += used
      const price = config.textPricing[row.model] ?? config.textPricing['*']
      if (price) cost += (row.promptTokens * price.inPerM + row.completionTokens * price.outPerM) / 1_000_000
      else if (used > 0) costKnown = false
    }
    if (moneyCap !== null && costKnown && cost >= moneyCap) return `约 ¥${cost.toFixed(2)}，已达上限 ¥${moneyCap}`
    if (tokenCap !== null && tokens >= tokenCap) return `${tokens} tokens，已达上限 ${tokenCap}`
    return null
  }

  private startOfLocalDay(): Date {
    const date = this.now()
    return new Date(date.getFullYear(), date.getMonth(), date.getDate())
  }
}

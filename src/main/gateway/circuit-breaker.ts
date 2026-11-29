import { GatewayError, type GatewayErrorKind } from './types.js'

export interface CircuitBreakerConfig {
  failureThreshold: number
  cooldownMs: number
}

const DEFAULT_CONFIG: CircuitBreakerConfig = { failureThreshold: 5, cooldownMs: 300_000 }

/** 不反映供应商健康度的错误类型，不计入失败 */
const IGNORED_KINDS: ReadonlySet<GatewayErrorKind> = new Set<GatewayErrorKind>([
  'CancelledError',
  'CircuitOpenError',
  'UsageLimitError',
  'ProviderConfigError',
  'ConflictError'
])

interface ProviderState { failures: number; openUntil: number }

/**
 * 供应商熔断（Circuit_Breaker，Req 11）。
 * 连续失败达阈值后，冷却期内对该供应商的请求直接拒绝；一次成功清零；冷却到期自动恢复（半开：放行后按结果清零或重新累加）。
 * 状态只在进程内 Map 维护，阈值与时长每次实时读取。
 */
export class CircuitBreaker {
  private readonly states = new Map<string, ProviderState>()

  constructor(
    private readonly configFor: () => CircuitBreakerConfig,
    private readonly now: () => number = Date.now
  ) {}

  /** 熔断中抛 CircuitOpenError；冷却到期则放行 */
  guard(providerId: string): void {
    const state = this.states.get(providerId)
    if (!state || state.openUntil <= 0) return
    const remaining = state.openUntil - this.now()
    if (remaining > 0) {
      const seconds = Math.ceil(remaining / 1000)
      throw new GatewayError('CircuitOpenError', `该供应商连续失败过多，已暂时熔断，约 ${seconds} 秒后自动恢复`)
    }
    // 冷却结束：进入半开，再失败一次即重新熔断
    state.openUntil = 0
    state.failures = Math.max(0, this.config().failureThreshold - 1)
  }

  onResult(providerId: string, ok: boolean, kind?: GatewayErrorKind): void {
    if (ok) {
      this.states.delete(providerId)
      return
    }
    if (kind && IGNORED_KINDS.has(kind)) return
    const config = this.config()
    const state = this.states.get(providerId) ?? { failures: 0, openUntil: 0 }
    state.failures += 1
    if (state.failures >= config.failureThreshold) state.openUntil = this.now() + config.cooldownMs
    this.states.set(providerId, state)
  }

  isOpen(providerId: string): boolean {
    const state = this.states.get(providerId)
    return !!state && state.openUntil > this.now()
  }

  private config(): CircuitBreakerConfig {
    try {
      const value = this.configFor()
      const threshold = Math.floor(Number(value.failureThreshold))
      const cooldown = Math.floor(Number(value.cooldownMs))
      if (Number.isFinite(threshold) && threshold >= 1 && Number.isFinite(cooldown) && cooldown >= 0) {
        return { failureThreshold: threshold, cooldownMs: cooldown }
      }
    } catch {
      // 设置读取失败回退默认值
    }
    return DEFAULT_CONFIG
  }
}

import { GatewayError } from './types.js'

export type LimiterCategory = 'text' | 'image'

const DEFAULT_LIMITS: Readonly<Record<LimiterCategory, number>> = { text: 6, image: 3 }

interface Waiter { grant: () => void; onAbort: () => void }

/**
 * 按供应商限制同时在途的模型请求数（Provider_Limiter，Req 9.1/9.2）。
 * 同一供应商、同一类别（文本 / 生图）各自计数；满了按先来后到排队，不直接失败；
 * 排队期间被取消立即以 CancelledError 结束。上限每次分配时实时读取，设置调大后排队请求立即放行。
 */
export class ProviderLimiter {
  private readonly running = new Map<string, number>()
  private readonly queues = new Map<string, Waiter[]>()

  constructor(private readonly limitFor: (category: LimiterCategory) => number) {}

  async run<T>(providerId: string, category: LimiterCategory, task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const key = `${category}:${providerId}`
    await this.acquire(key, category, signal)
    try {
      return await task()
    } finally {
      this.release(key, category)
    }
  }

  usage(providerId: string, category: LimiterCategory): { running: number; waiting: number; limit: number } {
    const key = `${category}:${providerId}`
    return { running: this.running.get(key) ?? 0, waiting: this.queues.get(key)?.length ?? 0, limit: this.limit(category) }
  }

  private limit(category: LimiterCategory): number {
    let value = Number.NaN
    try {
      value = Math.floor(Number(this.limitFor(category)))
    } catch {
      // 设置读取失败时回退默认值
    }
    return Number.isFinite(value) && value >= 1 ? value : DEFAULT_LIMITS[category]
  }

  private acquire(key: string, category: LimiterCategory, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(new GatewayError('CancelledError', '已取消本次请求'))
    if (!this.queues.get(key)?.length && (this.running.get(key) ?? 0) < this.limit(category)) {
      this.running.set(key, (this.running.get(key) ?? 0) + 1)
      return Promise.resolve()
    }
    return new Promise<void>((resolve, reject) => {
      const waiter: Waiter = {
        grant: () => {
          signal?.removeEventListener('abort', waiter.onAbort)
          this.running.set(key, (this.running.get(key) ?? 0) + 1)
          resolve()
        },
        onAbort: () => {
          const list = this.queues.get(key)
          const index = list ? list.indexOf(waiter) : -1
          if (list && index >= 0) list.splice(index, 1)
          if (list && !list.length) this.queues.delete(key)
          reject(new GatewayError('CancelledError', '已取消本次请求'))
        }
      }
      signal?.addEventListener('abort', waiter.onAbort, { once: true })
      const list = this.queues.get(key) ?? []
      list.push(waiter)
      this.queues.set(key, list)
    })
  }

  private release(key: string, category: LimiterCategory): void {
    const remaining = Math.max(0, (this.running.get(key) ?? 0) - 1)
    if (remaining) this.running.set(key, remaining)
    else this.running.delete(key)
    const queue = this.queues.get(key)
    while (queue?.length && (this.running.get(key) ?? 0) < this.limit(category)) queue.shift()!.grant()
    if (queue && !queue.length) this.queues.delete(key)
  }
}
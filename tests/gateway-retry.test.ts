import { afterEach, describe, expect, it, vi } from 'vitest'
import { ModelGateway, parseRetryAfterMs, retryDelayMs } from '../src/main/gateway/model-gateway.js'
import { ProviderLimiter } from '../src/main/gateway/provider-limiter.js'
import { GatewayError, isCancelledError } from '../src/main/gateway/types.js'
import type { AppDatabase } from '../src/main/database.js'
import type { KeyStore } from '../src/main/security/key-store.js'
import type { ProviderSummary } from '../src/shared/contracts.js'

function provider(): ProviderSummary {
  return {
    id: 'provider-1', displayName: '测试供应商', protocol: 'openai-compatible', baseUrl: 'http://127.0.0.1:9999/v1',
    defaultModel: 'm', enabled: true, isRelay: false,
    capabilities: { chat: true, jsonMode: false, streaming: false, vision: false, image: false },
    models: [{ id: 'model-1', providerId: 'provider-1', modelId: 'm', displayName: 'm', reasoningVariants: [], isDefault: true, enabled: true, createdAt: '', updatedAt: '' }],
    hasApiKey: true, verification: { configured: true, verified: false, stale: false }, createdAt: '', updatedAt: ''
  } as ProviderSummary
}

function makeGateway(limits?: { text: number; image: number }): ModelGateway {
  const database = {
    getProvider: vi.fn(() => provider()),
    recordModelCall: vi.fn(),
    ...(limits ? { settings: { read: () => limits } } : {})
  } as unknown as AppDatabase
  return new ModelGateway(database, { read: vi.fn(() => 'k') } as unknown as KeyStore)
}

const json = (payload: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json', ...headers } })
const ok = (content = 'ok'): Response => json({ model: 'm', choices: [{ message: { content }, finish_reason: 'stop' }] })
const ask = (gateway: ModelGateway, signal?: AbortSignal) =>
  gateway.chat({ providerId: 'provider-1', messages: [{ role: 'user', content: 'hi' }] }, { signal })
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('Retry-After parsing', () => {
  it('accepts seconds and HTTP dates and ignores junk', () => {
    expect(parseRetryAfterMs('5')).toBe(5_000)
    expect(parseRetryAfterMs('1.5')).toBe(1_500)
    const now = Date.parse('2026-12-01T00:00:00Z')
    expect(parseRetryAfterMs('Tue, 01 Dec 2026 00:00:10 GMT', now)).toBe(10_000)
    expect(parseRetryAfterMs('Tue, 01 Dec 2026 00:00:00 GMT', now + 5_000)).toBe(0)
    expect(parseRetryAfterMs('soon')).toBeUndefined()
    expect(parseRetryAfterMs('')).toBeUndefined()
    expect(parseRetryAfterMs(null)).toBeUndefined()
  })
})

describe('retry policy (Req 9.3-9.5, Property 9)', () => {
  it('backs off exponentially with jitter, never above 60s, at most 5 retries for 429', () => {
    const limited = new GatewayError('RateLimitError', 'x', 429)
    for (let retries = 0; retries < 5; retries += 1) {
      for (const r of [0, 0.5, 1]) {
        const delay = retryDelayMs(limited, retries, () => r)!
        const exponential = Math.min(60_000, 2_000 * 2 ** retries)
        expect(delay).toBeGreaterThanOrEqual(exponential / 2)
        expect(delay).toBeLessThanOrEqual(Math.min(60_000, exponential))
      }
    }
    expect(retryDelayMs(limited, 5)).toBeUndefined()
  })

  it('prefers Retry-After and stops when the server asks for more than 60s', () => {
    const advised = new GatewayError('RateLimitError', 'x', 429)
    advised.retryAfterMs = 3_000
    expect(retryDelayMs(advised, 0, () => 1)).toBe(3_000)
    advised.retryAfterMs = 120_000
    expect(retryDelayMs(advised, 0)).toBeUndefined()
  })

  it('does not retry exhausted quota, auth errors; keeps 2 retries for timeouts and 5 for 5xx', () => {
    const quota = new GatewayError('RateLimitError', 'x', 429)
    quota.retryable = false
    expect(retryDelayMs(quota, 0)).toBeUndefined()
    expect(retryDelayMs(new GatewayError('AuthError', 'x', 401), 0)).toBeUndefined()
    const timeout = new GatewayError('TimeoutError', 'x')
    expect(retryDelayMs(timeout, 1)).toBeDefined()
    expect(retryDelayMs(timeout, 2)).toBeUndefined()
    const upstream = new GatewayError('NetworkError', 'x', 503)
    expect(retryDelayMs(upstream, 4)).toBeDefined()
    expect(retryDelayMs(upstream, 5)).toBeUndefined()
  })
})

describe('ModelGateway.chat rate limiting', () => {
  it('waits for Retry-After before retrying', async () => {
    vi.useFakeTimers()
    const gateway = makeGateway()
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ error: { message: 'slow down' } }, 429, { 'retry-after': '3' }))
      .mockResolvedValueOnce(ok('after wait'))
    vi.stubGlobal('fetch', fetchMock)
    const pending = ask(gateway)
    await vi.advanceTimersByTimeAsync(2_900)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(200)
    await expect(pending).resolves.toMatchObject({ content: 'after wait' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('gives up after 5 retries and says the rate limit failed', async () => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(1)
    const gateway = makeGateway()
    const fetchMock = vi.fn(async () => json({ error: { message: 'too many requests' } }, 429))
    vi.stubGlobal('fetch', fetchMock)
    const caught = ask(gateway).catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(70_000)
    const error = await caught as GatewayError
    expect(error).toMatchObject({ kind: 'RateLimitError' })
    expect(error.message).toContain('限流失败')
    expect(error.message).toContain('已自动重试 5 次')
    expect(fetchMock).toHaveBeenCalledTimes(6)
  })

  it('does not retry when Retry-After exceeds 60s and reports the requested wait', async () => {
    const gateway = makeGateway()
    const fetchMock = vi.fn(async () => json({ error: { message: 'window' } }, 429, { 'retry-after': '120' }))
    vi.stubGlobal('fetch', fetchMock)
    const error = await ask(gateway).catch((e: unknown) => e) as GatewayError
    expect(error.kind).toBe('RateLimitError')
    expect(error.message).toContain('120 秒')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('does not retry a 429 caused by exhausted quota', async () => {
    const gateway = makeGateway()
    const fetchMock = vi.fn(async () => json({ error: { message: 'You exceeded your current quota, please check your plan and billing details.', code: 'insufficient_quota' } }, 429))
    vi.stubGlobal('fetch', fetchMock)
    const error = await ask(gateway).catch((e: unknown) => e) as GatewayError
    expect(error.kind).toBe('RateLimitError')
    expect(error.message).not.toContain('限流失败')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('cancels immediately while waiting to retry', async () => {
    vi.useFakeTimers()
    const gateway = makeGateway()
    const fetchMock = vi.fn(async () => json({ error: { message: 'busy' } }, 429, { 'retry-after': '30' }))
    vi.stubGlobal('fetch', fetchMock)
    const controller = new AbortController()
    const caught = ask(gateway, controller.signal).catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(1_000)
    controller.abort()
    expect(isCancelledError(await caught)).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('ProviderLimiter (Req 9.1, 9.2)', () => {
  it('queues calls beyond the per-provider limit and admits them in order', async () => {
    const limiter = new ProviderLimiter(() => 1)
    const order: string[] = []
    let releaseFirst!: () => void
    const first = limiter.run('p', 'text', () => new Promise<void>((resolve) => { order.push('first'); releaseFirst = resolve }))
    const second = limiter.run('p', 'text', async () => { order.push('second') })
    await flush()
    expect(order).toEqual(['first'])
    expect(limiter.usage('p', 'text')).toMatchObject({ running: 1, waiting: 1, limit: 1 })
    releaseFirst()
    await first
    await second
    expect(order).toEqual(['first', 'second'])
    expect(limiter.usage('p', 'text')).toMatchObject({ running: 0, waiting: 0 })
  })

  it('does not let one provider or category block another', async () => {
    const limiter = new ProviderLimiter(() => 1)
    let release!: () => void
    const busy = limiter.run('a', 'text', () => new Promise<void>((resolve) => { release = resolve }))
    let otherProvider = false
    let otherCategory = false
    await Promise.all([
      limiter.run('b', 'text', async () => { otherProvider = true }),
      limiter.run('a', 'image', async () => { otherCategory = true })
    ])
    expect(otherProvider && otherCategory).toBe(true)
    release()
    await busy
  })

  it('removes a cancelled call from the queue', async () => {
    const limiter = new ProviderLimiter(() => 1)
    let release!: () => void
    const first = limiter.run('p', 'text', () => new Promise<void>((resolve) => { release = resolve }))
    const controller = new AbortController()
    const queued = limiter.run('p', 'text', async () => 'never', controller.signal).catch((e: unknown) => e)
    await flush()
    controller.abort()
    expect(isCancelledError(await queued)).toBe(true)
    expect(limiter.usage('p', 'text').waiting).toBe(0)
    release()
    await first
    expect(limiter.usage('p', 'text').running).toBe(0)
  })

  it('falls back to defaults when the limit source is invalid', () => {
    expect(new ProviderLimiter(() => Number.NaN).usage('p', 'text').limit).toBe(6)
    expect(new ProviderLimiter(() => { throw new Error('bad') }).usage('p', 'image').limit).toBe(3)
  })

  it('ModelGateway serializes calls to one provider when its limit is 1', async () => {
    const gateway = makeGateway({ text: 1, image: 1 })
    let resolveFirst!: (response: Response) => void
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveFirst = resolve }))
      .mockImplementationOnce(async () => ok('second'))
    vi.stubGlobal('fetch', fetchMock)
    const a = ask(gateway)
    const b = ask(gateway)
    await flush()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    resolveFirst(ok('first'))
    await expect(a).resolves.toMatchObject({ content: 'first' })
    await expect(b).resolves.toMatchObject({ content: 'second' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})
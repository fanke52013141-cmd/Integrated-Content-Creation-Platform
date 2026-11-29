import type {
  MaterialSearchImageResult,
  MaterialSearchInput,
  MaterialSearchResult,
  MaterialSearchWebResult
} from '../../shared/contracts.js'
import type { AppDatabase } from '../database.js'
import { GatewayError } from '../gateway/types.js'
import type { KeyStore } from '../security/key-store.js'

export const DOUBAO_SEARCH_ENDPOINT = 'https://open.feedcoopapi.com/search_api/web_search'

interface DoubaoSearchResponse {
  ResponseMetadata?: {
    RequestId?: string
    Error?: { Code?: string; CodeN?: number; Message?: string }
  }
  Result?: {
    TimeCost?: number
    LogId?: string
    WebResults?: Array<{
      Id?: string
      Title?: string
      Url?: string
      SiteName?: string
      Snippet?: string
      Summary?: string
      PublishTime?: string
      RankScore?: number
      AuthInfoDes?: string
    }>
    ImageResults?: Array<{
      Id?: string
      Title?: string
      Url?: string
      SiteName?: string
      PublishTime?: string
      Image?: {
        Url?: string
        Width?: number
        Height?: number
        Shape?: string
        Watermark?: string
      }
    }>
  }
}

export class MaterialSearchService {
  private lastRequestAt = 0

  constructor(
    private readonly database: AppDatabase,
    private readonly keyStore: KeyStore,
    private readonly fallbackEndpoint = DOUBAO_SEARCH_ENDPOINT
  ) {}

  /** 解析生效的搜索供应商：启用的「搜索」类型模型所在供应商；密钥与端点都从它读取 */
  resolveSearchProvider(): { providerId: string; endpoint: string } | null {
    const provider = this.database.listProviders().find(
      (item) => item.enabled && item.hasApiKey && (item.accessMode ?? 'api') === 'api'
        && item.models.some((model) => model.enabled && (model.kind ?? 'text') === 'search')
    )
    if (!provider) return null
    return { providerId: provider.id, endpoint: resolveSearchEndpoint(provider.baseUrl.trim(), this.fallbackEndpoint) }
  }

  async search(input: MaterialSearchInput, signal?: AbortSignal): Promise<MaterialSearchResult> {
    throwIfCancelled(signal)
    const searchProvider = this.resolveSearchProvider()
    if (!searchProvider) throw new Error('尚未配置搜索模型：到「AI 服务」添加「豆包搜索」供应商并保存密钥后可联网搜索素材')
    const apiKey = this.keyStore.read(searchProvider.providerId)
    const count = input.type === 'web'
      ? Math.min(50, Math.max(1, input.count ?? 10))
      : Math.min(5, Math.max(1, input.count ?? 5))
    const payload = input.type === 'web'
      ? {
          Query: input.query.trim(),
          SearchType: 'web',
          Count: count,
          Filter: {
            // 应用只消费 Summary；实测 NeedContent:false 时 Summary 不变，整次请求从 1.3s 降到 0.24s
            NeedContent: false,
            NeedUrl: true,
            ...(input.sites?.trim() ? { Sites: input.sites.trim() } : {}),
            ...(input.authorityOnly ? { AuthInfoLevel: 1 } : {})
          },
          ...(input.timeRange ? { TimeRange: input.timeRange } : {})
        }
      : {
          Query: input.query.trim(),
          SearchType: 'image',
          Count: count
        }
    const startedAt = performance.now()
    const response = await this.request(searchProvider.endpoint, apiKey, payload, signal)
    const latencyMs = Math.round(performance.now() - startedAt)
    const metadata = response.ResponseMetadata
    if (metadata?.Error) throw searchError(metadata.Error.Code ?? String(metadata.Error.CodeN ?? ''), metadata.Error.Message)

    if (input.type === 'web') {
      const results: MaterialSearchWebResult[] = (response.Result?.WebResults ?? [])
        .flatMap((item) => {
          const id = item.Id?.trim()
          const title = item.Title?.trim()
          const sourceUrl = item.Url?.trim()
          if (!id || !title || !sourceUrl) return []
          return [{
            id,
            title,
            summary: item.Summary?.trim() ?? '',
            snippet: item.Snippet?.trim() ?? '',
            sourceUrl,
            sourceName: item.SiteName?.trim() || undefined,
            publishedAt: item.PublishTime?.trim() || undefined,
            authority: item.AuthInfoDes?.trim() || undefined,
            relevanceScore: typeof item.RankScore === 'number' ? item.RankScore : undefined
          }]
        })
      return {
        query: input.query.trim(), type: 'web', results, latencyMs,
        requestId: metadata?.RequestId, logId: response.Result?.LogId
      }
    }

    const results: MaterialSearchImageResult[] = (response.Result?.ImageResults ?? [])
      .flatMap((item) => {
        const id = item.Id?.trim()
        const imageUrl = item.Image?.Url?.trim()
        const sourceUrl = item.Url?.trim()
        if (!id || !imageUrl || !sourceUrl) return []
        return [{
          id,
          title: item.Title?.trim() || '未命名图片参考',
          sourceUrl,
          sourceName: item.SiteName?.trim() || undefined,
          publishedAt: item.PublishTime?.trim() || undefined,
          imageUrl,
          imageWidth: item.Image?.Width,
          imageHeight: item.Image?.Height,
          imageShape: item.Image?.Shape?.trim() || undefined,
          watermark: item.Image?.Watermark?.trim() || undefined
        }]
      })
    return {
      query: input.query.trim(), type: 'image', results, latencyMs,
      requestId: metadata?.RequestId, logId: response.Result?.LogId
    }
  }

  private async request(endpoint: string, apiKey: string, payload: Record<string, unknown>, signal?: AbortSignal): Promise<DoubaoSearchResponse> {
    const elapsed = Date.now() - this.lastRequestAt
    if (elapsed < 250) await cancellableDelay(250 - elapsed, signal)
    throwIfCancelled(signal)
    this.lastRequestAt = Date.now()

    let lastError: Error | undefined
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        const controller = new AbortController()
        const timeout = setTimeout(() => controller.abort(), 30_000)
        const onExternalAbort = () => controller.abort()
        signal?.addEventListener('abort', onExternalAbort, { once: true })
        try {
          const response = await fetch(endpoint, {
            method: 'POST',
            headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
            signal: controller.signal
          })
          const text = await response.text()
          let body: DoubaoSearchResponse
          try {
            body = JSON.parse(text) as DoubaoSearchResponse
          } catch {
            throw new Error(response.ok ? '搜索服务返回格式异常' : `搜索服务请求失败（HTTP ${response.status}）`)
          }
          if (!response.ok && !body.ResponseMetadata?.Error) {
            throw new Error(`搜索服务请求失败（HTTP ${response.status}）`)
          }
          if (body.ResponseMetadata?.Error?.Code === '10500' && attempt < 2) {
            await cancellableDelay(500, signal)
            continue
          }
          return body
        } finally {
          clearTimeout(timeout)
          signal?.removeEventListener('abort', onExternalAbort)
        }
      } catch (error) {
        throwIfCancelled(signal)
        lastError = error instanceof DOMException && error.name === 'AbortError'
          ? new Error('豆包搜索请求超过 30 秒')
          : error instanceof Error ? error : new Error('豆包搜索请求失败')
        if (attempt < 2) await cancellableDelay(500, signal)
      }
    }
    throw lastError ?? new Error('豆包搜索请求失败')
  }
}

function searchError(code: string, message?: string): Error {
  return new Error(doubaoSearchErrorMessage(code, message))
}

/**
 * 搜索端点解析：供应商 baseUrl 允许两种填法——
 * 纯站点根（https://open.feedcoopapi.com，预设与迁移都存这种）自动补 /search_api/web_search；
 * 已含路径的（含旧完整端点）原样使用；空值回落内置端点。
 */
export function resolveSearchEndpoint(baseUrl: string, fallback: string = DOUBAO_SEARCH_ENDPOINT): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '')
  if (!trimmed) return fallback
  if (/\/search_api\/web_search$/i.test(trimmed)) return trimmed
  if (/^https?:\/\/[^/]+$/i.test(trimmed)) return `${trimmed}/search_api/web_search`
  return trimmed
}

/** 豆包搜索错误码 → 用户可读文案（保存前探测与搜索共用） */
export function doubaoSearchErrorMessage(code: string, message?: string): string {
  const known: Record<string, string> = {
    '10400': '搜索参数无效，请检查搜索词和筛选条件',
    '10401': '豆包搜索 API Key 无效',
    '10402': '当前账号未开通该搜索类型',
    '10403': '当前账号没有豆包搜索权限',
    '10406': '豆包搜索免费额度已耗尽，请在控制台开通套餐或按量计费',
    '10409': '当前套餐不支持该搜索类型',
    '10410': '没有可用的豆包搜索套餐',
    '10412': '豆包搜索套餐额度不足',
    '700429': '豆包搜索请求过快，请稍后重试'
  }
  return known[code] ?? message?.slice(0, 300) ?? '豆包搜索服务暂不可用'
}

function throwIfCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new GatewayError('CancelledError', '已取消本次搜索')
}

/** 可取消的等待：取消时立即以 CancelledError 结束 */
function cancellableDelay(milliseconds: number, signal?: AbortSignal): Promise<void> {
  if (!signal) return delay(milliseconds)
  throwIfCancelled(signal)
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve() }, milliseconds)
    const onAbort = () => { clearTimeout(timer); reject(new GatewayError('CancelledError', '已取消本次搜索')) }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

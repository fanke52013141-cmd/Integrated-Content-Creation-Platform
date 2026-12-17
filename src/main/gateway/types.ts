export type GatewayErrorKind =
  | 'AuthError'
  | 'RateLimitError'
  | 'TimeoutError'
  | 'NetworkError'
  | 'ProviderError'
  | 'ParseError'
  | 'ProviderConfigError'
  | 'ConflictError'
  | 'CancelledError'
  | 'CircuitOpenError'
  | 'UsageLimitError'

export class GatewayError extends Error {
  /** 供应商通过 Retry-After 要求的等待时长（毫秒）；只有限流与服务不可用错误可能携带 */
  retryAfterMs?: number
  /** 明确不可自动重试（例如额度已耗尽的 429）；未设置时按错误类型判断 */
  retryable?: boolean
  /** 供应商明确返回 length / max_tokens，不是普通解析错误。 */
  outputTruncated?: boolean
  /** 图片提交可能已受理，不允许当作明确失败重新提交。 */
  imageResultPending?: boolean
  constructor(
    public readonly kind: GatewayErrorKind,
    message: string,
    public readonly status?: number
  ) {
    super(message)
    this.name = 'GatewayError'
  }
}

/** 生图 POST 通常计费且不幂等；HTTP/本地错误与供应商确认任务失败必须区分。 */
export class ImageGatewayError extends GatewayError {
  constructor(kind: GatewayErrorKind, message: string, readonly outcome: 'unknown' | 'failed', status?: number) {
    super(kind, message, status)
    this.imageResultPending = outcome === 'unknown'
    this.retryable = false
  }
}

export function isConfirmedImageFailure(error: unknown): boolean {
  if (error instanceof ImageGatewayError) return error.outcome === 'failed'
  // 兼容旧版即梦 CLI 适配器已有的、仅在明确失败状态产生的报文。
  return error instanceof GatewayError && error.kind === 'ProviderError' && /^(?:即梦)?生图任务失败：/.test(error.message)
}

export function isCancelledError(error: unknown): error is GatewayError {
  return error instanceof GatewayError && error.kind === 'CancelledError'
}

export interface UnifiedMessage {
  role: 'system' | 'user' | 'assistant'
  content: string | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }>
}

export interface BlockExtraction {
  tag: string
  occurrence?: 'first' | 'last' | 'all'
  includeTags?: boolean
}

export interface UnifiedRequest {
  providerId: string
  model?: string
  messages: UnifiedMessage[]
  temperature?: number
  maxTokens?: number
  jsonMode?: boolean
  extractBlock?: BlockExtraction
  /** 取消信号：触发后请求中止并抛出 CancelledError */
  signal?: AbortSignal
}

export interface UnifiedResponse {
  providerId: string
  model: string
  content: string
  extracted?: string | string[]
  extractionMatched: boolean
  finishReason?: string
  promptTokens?: number
  completionTokens?: number
  latencyMs: number
  jsonModeSimulated: boolean
}

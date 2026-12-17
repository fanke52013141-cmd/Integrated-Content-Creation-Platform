import type { AppDatabase } from '../database.js'
import type { KeyStore } from '../security/key-store.js'
import type { ImageQuality, ImageResolution } from '../../shared/contracts.js'
import { dreaminaGenerateImage, dreaminaPollResult, dreaminaStatus, downloadReferenceImage } from './dreamina-cli.js'
import { doubaoSearchErrorMessage, resolveSearchEndpoint } from '../services/material-search-service.js'
import { extractTaggedBlock } from './extract-block.js'
import {
  hasUsableImage, imageCost, imageItems, imageTaskId, imageTaskStatus, isCompleteImageStatus,
  isFailedImageStatus, isImageTaskId, parseImageResponse, safeImageProviderMessage, type ImageResponse
} from './image-result.js'
import { ProviderLimiter, type LimiterCategory } from './provider-limiter.js'
import { CircuitBreaker } from './circuit-breaker.js'
import { UsageGuard } from './usage-guard.js'
import { currentTaskContext } from '../services/task-runner.js'
import { CIRCUIT_BREAKER_SETTING, PROVIDER_CONCURRENCY_SETTING, USAGE_LIMIT_SETTING } from '../repositories/settings-catalog.js'
import {
  GatewayError,
  ImageGatewayError,
  isCancelledError,
  type GatewayErrorKind,
  type UnifiedRequest,
  type UnifiedResponse
} from './types.js'

interface OpenAiResponse {
  model?: string
  choices?: Array<{
    message?: { content?: string | null; reasoning_content?: string | null }
    finish_reason?: string
  }>
  usage?: {
    prompt_tokens?: number
    completion_tokens?: number
  }
  error?: {
    message?: string
  }
}

interface OpenAiStreamChunk {
  model?: string
  choices?: Array<{
    delta?: { content?: string | null; reasoning_content?: string | null }
    finish_reason?: string
  }>
  usage?: {
    prompt_tokens?: number
    completion_tokens?: number
  }
}

interface ImageResult {
  base64: string
  model?: string
  taskId?: string
  costUsd?: number
  remoteUrl?: string
}

/** 非流式对话单次尝试超时（兼容推理型模型思考耗时） */
const CHAT_TIMEOUT_MS = 120_000
/**
 * 生图提交单次超时。提交接口不是幂等的（每次 POST 都会新建任务），
 * 因此只发一次、超时不重试，避免一笔点击创建多个任务、重复扣费。
 */
const IMAGE_SUBMIT_TIMEOUT_MS = 60_000
/** 同步像素制生图端点（如 api.999555999.com）单张耗时 60–120s，HTTP 超时需 ≥300s */
const SYNC_IMAGE_TIMEOUT_MS = 320_000
/** 生图任务轮询总预算：异步任务制供应商可能跑几分钟，不能沿用提交超时 */
const IMAGE_TASK_TIMEOUT_MS = 10 * 60_000
const IMAGE_FETCH_TIMEOUT_MS = 30_000
const IMAGE_POLL_INTERVAL_MS = 3_000
/** 流式请求空闲超时：超过该时长没有收到任何新数据即判定中断 */
const STREAM_IDLE_TIMEOUT_MS = 60_000
/** 流式请求总时长上限（长文生成兜底，避免无限挂起） */
const STREAM_TOTAL_TIMEOUT_MS = 10 * 60_000

/**
 * 提取助手回复文本。推理型模型（如 GLM-5.2）常把回复放在 reasoning_content、
 * 而 message.content 为 null，这里做回退以确保解析不到空内容。
 */
function extractReplyText(message?: { content?: string | null; reasoning_content?: string | null }): string {
  if (!message) return ''
  const content = typeof message.content === 'string' ? message.content.trim() : ''
  if (content) return content
  const reasoning = typeof message.reasoning_content === 'string' ? message.reasoning_content.trim() : ''
  return reasoning
}

export interface ChatOptions {
  signal?: AbortSignal
}

interface NonStreamingChatOptions extends ChatOptions {
  /** 对明确约定请求次数的操作，网络错误、限流及 JSON 降级均不隐式重发。 */
  singleAttempt?: boolean
  /** 严格的结构化判断不能把供应商的推理草稿当作已交付的答案。 */
  assistantContentOnly?: boolean
  /** 在实际获得供应商队列名额后再核对来源版本和绑定。 */
  beforeSend?(): void
}

export interface ChatStreamOptions extends ChatOptions {
  /** 流式中断重试前回调：上层应清空已收到的半截预览 */
  onRetry?: () => void
}

export class ModelGateway {
  /** 按供应商限制同时在途请求数（Req 9.1/9.2）；上限实时读取 Settings_Store，读取失败回退默认值 */
  private readonly limiter: ProviderLimiter
  /** 供应商熔断（Req 11）：在限流之前拦截，按调用结果累计 */
  private readonly breaker: CircuitBreaker
  /** 用量上限（Req 10）：默认关闭；后台任务超限在出站最前拒绝 */
  readonly usageGuard: UsageGuard

  constructor(
    private readonly database: AppDatabase,
    private readonly keyStore: KeyStore
  ) {
    this.limiter = new ProviderLimiter((category) => {
      const limits = this.database.settings?.read(PROVIDER_CONCURRENCY_SETTING)
      return limits ? limits[category] : Number.NaN
    })
    this.usageGuard = new UsageGuard(this.database, () => this.database.settings?.read(USAGE_LIMIT_SETTING) ?? USAGE_LIMIT_SETTING.fallback)
    this.breaker = new CircuitBreaker(() => this.database.settings?.read(CIRCUIT_BREAKER_SETTING) ?? CIRCUIT_BREAKER_SETTING.fallback)
  }

  /** 出站统一入口：熔断 guard → 限流排队 → 执行，并按结果更新熔断状态 */
  private async executeOutbound<T>(providerId: string, category: LimiterCategory, run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const task = currentTaskContext()
    this.usageGuard.precheck({ taskId: task?.taskId, origin: task?.origin })
    this.breaker.guard(providerId)
    try {
      const result = await this.limiter.run(providerId, category, run, signal)
      this.breaker.onResult(providerId, true)
      return result
    } catch (error) {
      const kind = error instanceof GatewayError ? error.kind : undefined
      this.breaker.onResult(providerId, false, kind)
      throw error
    }
  }

  /**
   * 未保存前使用表单里的 baseUrl / apiKey / 模型做一次最小对话测试。
   * 不依赖已保存的供应商配置，测试结果不会加密落库。
   */
  async testDraft(input: {
    providerId?: string
    baseUrl: string
    apiKey?: string
    model?: string
    mode?: 'chat' | 'image' | 'search' | 'cli'
    onLog?: (entry: { success: boolean; latencyMs: number; model: string; errorKind?: string; errorMessage?: string }) => void
  }): Promise<{ latencyMs: number; model: string; message: string }> {
    const model = input.model?.trim() || '默认模型'
    // 即梦 CLI 凭自身登录态，不涉及密钥；其余通道需要表单密钥或已保存密钥
    if (input.mode === 'cli') return this.testCliDraft(input, model)

    const apiKey = input.apiKey?.trim()
      ? input.apiKey.trim()
      : input.providerId
        ? this.keyStore.read(input.providerId)
        : ''
    if (!apiKey) throw new GatewayError('ProviderConfigError', '请先填写访问密钥，或使用已保存密钥的连接')

    if (input.mode === 'image') return this.testImageDraft(input, apiKey, model)
    if (input.mode === 'search') return this.testSearchDraft(input, apiKey, model)

    const endpoint = buildChatEndpoint(input.baseUrl)
    const startedAt = performance.now()
    try {
      const result = await this.requestJsonOnce<OpenAiResponse>(endpoint, apiKey, {
        model,
        messages: [{ role: 'user', content: '只回复 OK' }],
        temperature: 0,
        max_tokens: 16
      })
      const content = extractReplyText(result.choices?.[0]?.message)
      if (!content) throw new GatewayError('ParseError', '供应商连接成功，但模型返回了空内容，请检查模型标识是否正确')
      const latencyMs = Math.round(performance.now() - startedAt)
      const responseModel = result.model ?? model
      input.onLog?.({ success: true, latencyMs, model: responseModel })
      return {
        latencyMs,
        model: responseModel,
        message: `连接成功 · 模型 ${responseModel} 正常响应`
      }
    } catch (error) {
      const latencyMs = Math.round(performance.now() - startedAt)
      const normalized = normalizeError(error, endpoint)
      input.onLog?.({
        success: false,
        latencyMs,
        model,
        errorKind: normalized.kind,
        errorMessage: normalized.message
      })
      throw normalized
    }
  }

  /**
   * 只探测生图接口是否响应；不是成图验收。空提示词被明确校验拒绝是正常结果。
   * 部分供应商可能仍接受空提示词，所以保持单次提交、不重定向、不自动续查。
   */
  private async testImageDraft(
    input: { baseUrl: string; onLog?: (entry: { success: boolean; latencyMs: number; model: string; errorKind?: string; errorMessage?: string }) => void },
    apiKey: string,
    model: string
  ): Promise<{ latencyMs: number; model: string; message: string }> {
    const endpoint = buildImageEndpoint(input.baseUrl)
    const startedAt = performance.now()
    try {
      const probeBody = /api\.999555999\.com/i.test(input.baseUrl)
        ? { model, prompt: ' ', n: 1, size: '1024x1024' }
        : { model, prompt: ' ', n: 1, response_format: 'url' }
      const response = await fetch(endpoint, {
        method: 'POST',
        redirect: 'manual',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(probeBody),
        signal: AbortSignal.timeout(IMAGE_FETCH_TIMEOUT_MS)
      })
      if (response.status === 401 || response.status === 403) {
        throw new GatewayError('AuthError', `生图端点鉴权失败（HTTP ${response.status}），请检查访问密钥`, response.status)
      }
      const text = await response.text()
      const latencyMs = Math.round(performance.now() - startedAt)
      const ok = (message: string): { latencyMs: number; model: string; message: string } => {
        input.onLog?.({ success: true, latencyMs, model })
        return { latencyMs, model, message }
      }
      if (response.ok) {
        let body: ImageResponse
        try {
          body = parseImageResponse(text)
        } catch {
          throw new GatewayError('ParseError', `生图端点返回了无法解析的响应（HTTP ${response.status}）`, response.status)
        }
        const status = imageTaskStatus(body)
        if (isFailedImageStatus(status)) throw failedImageResponse(body, apiKey)
        if (status === 'expired') throw expiredImageResponse()
        if (body.error) throw new GatewayError('ProviderError', safeImageProviderMessage(body.error.message, apiKey) ?? '生图端点返回错误')
        if (imageItems(body).length || imageTaskId(body)) {
          return ok(`连接成功 · 生图端点可达（模型 ${model}，未验证图片可下载）`)
        }
        throw new GatewayError('ParseError', '生图端点未返回图片或有效任务标识', response.status)
      }
      const detail = safeImageProviderMessage(extractErrorMessage(text), apiKey)
      const promptRequired = /(?:prompt|提示词).{0,40}(?:不能为空|不可为空|必填|为空|缺失|required|empty|blank|missing)|(?:缺少|必填|required|empty|blank|missing).{0,40}(?:prompt|提示词)/i
      if ((response.status === 400 || response.status === 422) && detail && promptRequired.test(detail)) {
        return ok(`连接成功 · 生图端点可达（空提示词被拒绝，未验证实图）`)
      }
      throw new GatewayError('ProviderError', detail ?? `生图端点请求失败（HTTP ${response.status}）`, response.status)
    } catch (error) {
      const latencyMs = Math.round(performance.now() - startedAt)
      const normalized = normalizeError(error, endpoint)
      input.onLog?.({ success: false, latencyMs, model, errorKind: normalized.kind, errorMessage: normalized.message })
      throw normalized
    }
  }

  /**
   * 搜索端点连通性探测：用表单里的密钥做一次最小 web 搜索（消耗 1 次额度）。
   * 豆包搜索的错误放在 200 响应体的 ResponseMetadata.Error 里，必须解析后才算通过。
   */
  private async testSearchDraft(
    input: { baseUrl: string; onLog?: (entry: { success: boolean; latencyMs: number; model: string; errorKind?: string; errorMessage?: string }) => void },
    apiKey: string,
    model: string
  ): Promise<{ latencyMs: number; model: string; message: string }> {
    const endpoint = resolveSearchEndpoint(input.baseUrl)
    const startedAt = performance.now()
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ Query: '测试', SearchType: 'web', Count: 1, Filter: { NeedContent: false, NeedUrl: true } }),
        signal: AbortSignal.timeout(30_000)
      })
      const text = await response.text()
      let body: { ResponseMetadata?: { Error?: { Code?: string; CodeN?: number; Message?: string } } }
      try {
        body = JSON.parse(text) as { ResponseMetadata?: { Error?: { Code?: string; CodeN?: number; Message?: string } } }
      } catch {
        throw new GatewayError('ParseError', `搜索端点返回了无法解析的响应（HTTP ${response.status}）`, response.status)
      }
      const error = body.ResponseMetadata?.Error
      if (error) {
        throw new GatewayError('AuthError', doubaoSearchErrorMessage(error.Code ?? String(error.CodeN ?? ''), error.Message))
      }
      const latencyMs = Math.round(performance.now() - startedAt)
      input.onLog?.({ success: true, latencyMs, model })
      return { latencyMs, model, message: `连接成功 · 搜索端点可用（已消耗 1 次搜索额度）` }
    } catch (error) {
      const latencyMs = Math.round(performance.now() - startedAt)
      const normalized = normalizeError(error, endpoint)
      input.onLog?.({ success: false, latencyMs, model, errorKind: normalized.kind, errorMessage: normalized.message })
      throw normalized
    }
  }

  /** 即梦 CLI 探测：检查安装与登录态（user_credit 不消耗生图额度） */
  private async testCliDraft(
    input: { onLog?: (entry: { success: boolean; latencyMs: number; model: string; errorKind?: string; errorMessage?: string }) => void },
    model: string
  ): Promise<{ latencyMs: number; model: string; message: string }> {
    const startedAt = performance.now()
    try {
      const status = await dreaminaStatus()
      const latencyMs = Math.round(performance.now() - startedAt)
      if (!status.installed) throw new GatewayError('ProviderConfigError', status.message ?? '未检测到即梦 CLI')
      if (!status.loggedIn) throw new GatewayError('AuthError', status.message ?? '尚未登录即梦，请点击「登录即梦」完成授权')
      input.onLog?.({ success: true, latencyMs, model })
      return {
        latencyMs,
        model,
        message: `连接成功 · 即梦 CLI 已登录${status.totalCredit !== undefined ? `（剩余额度 ${status.totalCredit}${status.vipLevel ? ` · ${status.vipLevel}` : ''}）` : ''}`
      }
    } catch (error) {
      const latencyMs = Math.round(performance.now() - startedAt)
      const normalized = normalizeError(error)
      input.onLog?.({ success: false, latencyMs, model, errorKind: normalized.kind, errorMessage: normalized.message })
      throw normalized
    }
  }

  async chat(request: UnifiedRequest, options?: NonStreamingChatOptions): Promise<UnifiedResponse> {
    options = withRequestSignal(request, options)
    return this.executeOutbound(request.providerId, 'text', () => this.chatDirect(request, options), options?.signal)
  }

  private async chatDirect(request: UnifiedRequest, options?: NonStreamingChatOptions): Promise<UnifiedResponse> {
    options?.beforeSend?.()
    const provider = this.database.getProvider(request.providerId)
    if (!provider || !provider.enabled) {
      throw new GatewayError('ProviderConfigError', '供应商不存在或已停用')
    }
    if (!provider.capabilities.chat) {
      throw new GatewayError('ProviderConfigError', '该供应商未启用文本对话能力')
    }

    const selectedModel = resolveModel(provider.models, request.model)
    const model = selectedModel.modelId
    const chatParams = resolveChatParams(model, selectedModel.params)
    const apiKey = this.keyStore.read(provider.id)
    const endpoint = buildChatEndpoint(provider.baseUrl)
    const jsonModeSimulated = Boolean(request.jsonMode && !provider.capabilities.jsonMode)
    const startedAt = performance.now()

    try {
      const buildChatBody = (useJsonMode: boolean) => ({
        temperature: request.temperature ?? 0.4,
        ...chatParams,
        model,
        messages: request.messages,
        ...(request.maxTokens ? { max_tokens: request.maxTokens } : {}),
        ...(request.jsonMode && useJsonMode
          ? { response_format: { type: 'json_object' } }
          : {})
      })
      const jsonModeWanted = Boolean(request.jsonMode) && !jsonModeSimulated
      let result = options?.singleAttempt
        ? await this.requestJsonOnce<OpenAiResponse>(endpoint, apiKey, buildChatBody(jsonModeWanted), options.signal, CHAT_TIMEOUT_MS)
        : await this.requestJsonWithRetry<OpenAiResponse>(endpoint, apiKey, buildChatBody(jsonModeWanted), options?.signal, CHAT_TIMEOUT_MS)

      // 推理型模型在 json_object 约束下可能把输出预算大量耗在思考上
      // （实测 GLM-5.3-flash：思考量随机波动，超预算时 finish_reason=length，
      //   正文为空或 JSON 被截断）。去掉结构化约束重试一次：
      // 系统提示词本身已要求「只返回 JSON」，多数供应商都能遵守。
      const firstContent = extractReplyText(result.choices?.[0]?.message)
      const firstFinish = result.choices?.[0]?.finish_reason
      if (!options?.singleAttempt && jsonModeWanted && firstFinish === 'length' && (!firstContent || !isWellFormedJson(firstContent))) {
        result = await this.requestJsonWithRetry<OpenAiResponse>(endpoint, apiKey, buildChatBody(false), options?.signal, CHAT_TIMEOUT_MS)
      }

      const latencyMs = Math.round(performance.now() - startedAt)
      const finalMessage = result.choices?.[0]?.message
      const finalReason = result.choices?.[0]?.finish_reason?.trim().toLowerCase()
      const reportedIncomplete = ['length', 'max_tokens', 'content_filter', 'refusal'].includes(finalReason ?? '')
      const assistantContent = typeof finalMessage?.content === 'string' ? finalMessage.content.trim() : ''
      // 严格模式将明确的终止标记交还给调用方，但从不采用 reasoning_content。
      if (!options?.assistantContentOnly && (finalReason === 'length' || finalReason === 'max_tokens') && !assistantContent) {
        const error = new GatewayError('ParseError', '模型达到输出上限但未输出正文：请在「模型配置」调大该模型的输出上限，或改用输出上限更高的模型')
        error.outputTruncated = true
        error.retryable = false
        throw error
      }
      const content = options?.assistantContentOnly ? assistantContent : extractReplyText(finalMessage)
      if (!content && !(options?.assistantContentOnly && reportedIncomplete)) {
        // 推理型模型（GLM-5.3 等）会把输出预算耗在 reasoning 上：finish_reason=length 且正文为空
        const finishReason = result.choices?.[0]?.finish_reason
        throw new GatewayError('ParseError', finishReason === 'length'
          ? '模型在输出上限内只完成了推理、未输出正文（被长度截断）：请在「模型配置」调大该模型的输出上限，或改用输出上限更高的模型'
          : '模型返回了空内容，请确认该模型的回复是否放在额外字段中')
      }

      const extraction = request.extractBlock
        ? extractTaggedBlock(content, request.extractBlock)
        : { matched: false, value: undefined }

      this.database.recordModelCall({
        providerId: provider.id,
        model: result.model ?? model,
        latencyMs,
        promptTokens: result.usage?.prompt_tokens,
        completionTokens: result.usage?.completion_tokens,
        success: true
      })

      return {
        providerId: provider.id,
        model: result.model ?? model,
        content,
        extracted: extraction.value,
        extractionMatched: extraction.matched,
        finishReason: result.choices?.[0]?.finish_reason,
        promptTokens: result.usage?.prompt_tokens,
        completionTokens: result.usage?.completion_tokens,
        latencyMs,
        jsonModeSimulated
      }
    } catch (error) {
      const latencyMs = Math.round(performance.now() - startedAt)
      const normalized = normalizeError(error, endpoint, options?.signal)
      this.database.recordModelCall({
        providerId: provider.id,
        model,
        latencyMs,
        success: false,
        errorKind: normalized.kind,
        errorMessage: normalized.message
      })
      throw normalized
    }
  }

  /**
   * 流式对话：通过 SSE（Server-Sent Events）逐 token 推送增量内容。
   * onDelta 在每收到一段文本时被调用；方法完成后返回与 chat() 相同的 UnifiedResponse。
   * 流式过程中断（空闲超时 / 网络抖动）会自动整段重试一次，重试前回调 onRetry 通知上层清空半截内容。
   */
  async chatStream(
    request: UnifiedRequest,
    onDelta: (delta: string) => void,
    options?: ChatStreamOptions
  ): Promise<UnifiedResponse> {
    options = withRequestSignal(request, options)
    return this.executeOutbound(request.providerId, 'text', () => this.chatStreamDirect(request, onDelta, options), options?.signal)
  }

  private async chatStreamDirect(
    request: UnifiedRequest,
    onDelta: (delta: string) => void,
    options?: ChatStreamOptions
  ): Promise<UnifiedResponse> {
    const provider = this.database.getProvider(request.providerId)
    if (!provider || !provider.enabled) {
      throw new GatewayError('ProviderConfigError', '供应商不存在或已停用')
    }
    if (!provider.capabilities.chat) {
      throw new GatewayError('ProviderConfigError', '该供应商未启用文本对话能力')
    }

    const selectedModel = resolveModel(provider.models, request.model)
    const model = selectedModel.modelId
    const chatParams = resolveChatParams(model, selectedModel.params)
    const apiKey = this.keyStore.read(provider.id)
    const endpoint = buildChatEndpoint(provider.baseUrl)
    const jsonModeSimulated = Boolean(request.jsonMode && !provider.capabilities.jsonMode)
    const startedAt = performance.now()

    const body = {
      temperature: request.temperature ?? 0.4,
      ...chatParams,
      model,
      messages: request.messages,
      stream: true,
      stream_options: { include_usage: true },
      ...(request.maxTokens ? { max_tokens: request.maxTokens } : {}),
      ...(request.jsonMode && !jsonModeSimulated
        ? { response_format: { type: 'json_object' } }
        : {})
    }

    try {
      let result: Awaited<ReturnType<ModelGateway['requestStreamOnce']>> | undefined
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        try {
          result = await this.requestStreamOnce(endpoint, apiKey, body, onDelta, options?.signal)
          break
        } catch (error) {
          const normalized = normalizeError(error, endpoint, options?.signal)
          if (normalized.kind === 'CancelledError' || !shouldRetry(normalized) || attempt === 2) throw normalized
          // 限流时先按 Retry-After / 退避等待再重连，避免立刻再次撞上限流
          if (normalized.kind === 'RateLimitError') {
            const delay = retryDelayMs(normalized, 0)
            if (delay === undefined) throw finalRetryError(normalized, 0)
            await sleepWithSignal(delay, options?.signal)
          }
          options?.onRetry?.()
        }
      }
      if (!result) throw new GatewayError('NetworkError', '模型请求失败')

      const latencyMs = Math.round(performance.now() - startedAt)
      if (!result.content) throw new GatewayError('ParseError', '模型返回了空内容，请确认该模型的回复是否放在额外字段中')

      const extraction = request.extractBlock
        ? extractTaggedBlock(result.content, request.extractBlock)
        : { matched: false, value: undefined }

      this.database.recordModelCall({
        providerId: provider.id,
        model: result.responseModel ?? model,
        latencyMs,
        promptTokens: result.promptTokens,
        completionTokens: result.completionTokens,
        success: true
      })

      return {
        providerId: provider.id,
        model: result.responseModel ?? model,
        content: result.content,
        extracted: extraction.value,
        extractionMatched: extraction.matched,
        finishReason: result.finishReason,
        promptTokens: result.promptTokens,
        completionTokens: result.completionTokens,
        latencyMs,
        jsonModeSimulated
      }
    } catch (error) {
      const latencyMs = Math.round(performance.now() - startedAt)
      const normalized = normalizeError(error, endpoint, options?.signal)
      this.database.recordModelCall({
        providerId: provider.id,
        model,
        latencyMs,
        success: false,
        errorKind: normalized.kind,
        errorMessage: normalized.message
      })
      throw normalized
    }
  }

  /**
   * 图片生成：调用 OpenAI 兼容的 /images/generations 接口，返回 base64 图像数据。
   *
   * 尺寸统一按「比例」下发：gpt-image-2 系列是比例制接口，传 16:9 这类值；
   * 传像素尺寸（1024x1024）时上游对中文提示词会直接报 invalid_input，
   * 所以像素尺寸在这里一律换算成最简比例，真正需要精确像素时由调用层本地缩放。
   */
  generateImage(input: Parameters<ModelGateway['generateImageDirect']>[0]): ReturnType<ModelGateway['generateImageDirect']> {
    return this.executeOutbound(input.providerId, 'image', () => this.generateImageDirect(input), input.signal)
  }

  private async generateImageDirect(input: {
    providerId: string
    model: string
    prompt: string
    /** 目标比例（优先），如 16:9 / 21:9 */
    ratio?: string
    /** 像素尺寸（兼容旧调用），会换算成比例 */
    size?: string
    /** 质量档位，默认由调用层决定（产品默认 low） */
    quality?: ImageQuality
    /** 分辨率档位；比例制供应商用它约束输出像素 */
    resolution?: ImageResolution
    /** 透明背景；仅对支持的模型生效 */
    background?: 'transparent'
    signal?: AbortSignal
    /** 提交成功、拿到任务 id 时回调（用于落库，重启后续查） */
    onTaskCreated?: (taskId: string) => void
    /** 轮询进度回调（0–100） */
    onProgress?: (progress: number) => void
  }): Promise<{
    base64: string
    model: string
    providerId: string
    latencyMs: number
    taskId?: string
    costUsd?: number
    remoteUrl?: string
  }> {
    const provider = this.database.getProvider(input.providerId)
    if (!provider || !provider.enabled) {
      throw new GatewayError('ProviderConfigError', '供应商不存在或已停用')
    }
    if (!provider.capabilities.image) {
      throw new GatewayError('ProviderConfigError', '该供应商未启用图片生成能力，请先在「模型网关」中勾选')
    }
    const startedAt = performance.now()

    // 即梦本机 CLI：无 HTTP 端点，走 CLI 提交+轮询；分辨率取「图片最低 2k」，高档质量升 4k
    if (provider.accessMode === 'dreamina-cli') {
      try {
        const result = await dreaminaGenerateImage({
          model: input.model,
          prompt: input.prompt,
          ratio: normalizeImageRatio(input.ratio) ?? normalizeImageRatio(input.size),
          resolution: dreaminaResolution(input.resolution, input.quality),
          signal: input.signal,
          onTaskCreated: input.onTaskCreated,
          onProgress: input.onProgress
        })
        await validateCliImage(result.base64)
        const latencyMs = Math.round(performance.now() - startedAt)
        this.database.recordModelCall({
          providerId: provider.id,
          model: input.model,
          latencyMs,
          success: true,
          taskId: result.submitId
        })
        return {
          base64: result.base64,
          model: result.model,
          providerId: provider.id,
          latencyMs,
          taskId: result.submitId,
          remoteUrl: result.remoteUrl
        }
      } catch (error) {
        const latencyMs = Math.round(performance.now() - startedAt)
        const normalized = normalizeError(error, undefined, input.signal)
        this.database.recordModelCall({
          providerId: provider.id,
          model: input.model,
          latencyMs,
          success: false,
          errorKind: normalized.kind,
          errorMessage: normalized.message
        })
        throw normalized
      }
    }

    const apiKey = this.keyStore.read(provider.id)
    const endpoint = buildImageEndpoint(provider.baseUrl)
    const modelConfig = provider.models.find((m) => m.modelId === input.model)
    const isPixelSyncEndpoint =
      /api\.999555999\.com/i.test(provider.baseUrl) ||
      modelConfig?.params?.imageMode === 'pixel-sync'

    let taskId: string | undefined
    try {
      const isGptImageSeries = /^gpt-image-/i.test(input.model)
      const requestedSize = normalizeImageRatio(input.ratio)
        ?? (isGptImageSeries ? normalizeImageRatio(input.size) : input.size?.trim() || undefined)
      // 只有已确认供应商支持时才显式请其返回 Base64。异步中转保持原有 url 默认，像素端点保持原有无格式参数。
      const configuredFormat = modelConfig?.params?.imageResponseFormat
      const responseFormat = configuredFormat === 'b64_json' || configuredFormat === 'url' ? configuredFormat
        : isPixelSyncEndpoint ? undefined : 'url'
      const payload = await this.submitImageOnce(endpoint, apiKey, {
        model: input.model, prompt: input.prompt, n: 1,
        ...(responseFormat ? { response_format: responseFormat } : {}),
        ...(isPixelSyncEndpoint ? { size: resolveSyncPixelImageSize(input.ratio, input.size) } : {
          ...(requestedSize ? { size: requestedSize } : {}),
          ...(isGptImageSeries && input.quality ? { quality: input.quality } : {}),
          ...(isGptImageSeries && input.resolution ? { resolution: input.resolution } : {}),
          ...(isGptImageSeries && input.background ? { background: input.background } : {})
        })
      }, isPixelSyncEndpoint ? SYNC_IMAGE_TIMEOUT_MS : IMAGE_SUBMIT_TIMEOUT_MS, input.signal)
      const result = await this.resolveImageSubmission(payload, endpoint, apiKey, input.signal, input.onProgress, id => {
        taskId = id
        input.onTaskCreated?.(id)
      })
      const latencyMs = Math.round(performance.now() - startedAt)
      this.database.recordModelCall({ providerId: provider.id, model: input.model, latencyMs, success: true, costUsd: result.costUsd, taskId })
      return { ...result, model: result.model ?? input.model, providerId: provider.id, latencyMs }
    } catch (error) {
      const normalized = normalizeError(error, endpoint, input.signal)
      this.database.recordModelCall({
        providerId: provider.id, model: input.model, latencyMs: Math.round(performance.now() - startedAt),
        success: false, errorKind: normalized.kind, errorMessage: normalized.message, taskId
      })
      throw normalized
    }
  }

  /**
   * 上传本地图片换取公网 URL（ToAPIs /v1/uploads/images）。
   * 参考图编辑只接受公网地址，本地图片必须先走这一步。
   */
  async uploadImage(input: {
    providerId: string
    bytes: Buffer
    fileName: string
    mimeType?: string
    signal?: AbortSignal
  }): Promise<string> {
    const provider = this.database.getProvider(input.providerId)
    if (!provider || !provider.enabled) throw new GatewayError('ProviderConfigError', '供应商不存在或已停用')
    const apiKey = this.keyStore.read(provider.id)
    const endpoint = buildApiBase(provider.baseUrl, '/uploads/images')
    const form = new FormData()
    form.set('file', new Blob([new Uint8Array(input.bytes)], { type: input.mimeType ?? 'image/png' }), input.fileName)
    const { signal, cleanup } = combineSignals(input.signal, IMAGE_SUBMIT_TIMEOUT_MS)
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}` },
        body: form,
        signal
      })
      const text = await response.text()
      if (!response.ok) throw fromHttpError(response.status, extractErrorMessage(text), endpoint, response.headers?.get?.('retry-after'))
      let payload: { data?: { url?: string }; url?: string }
      try {
        payload = JSON.parse(text) as { data?: { url?: string }; url?: string }
      } catch {
        throw new GatewayError('ParseError', `上传接口返回了无法解析的响应（HTTP ${response.status}）`, response.status)
      }
      const url = payload.data?.url ?? payload.url
      if (!url) throw new GatewayError('ParseError', '图片上传成功但未返回可访问地址')
      return url
    } catch (error) {
      throw normalizeError(error, endpoint, input.signal)
    } finally {
      cleanup()
    }
  }

  /**
   * 参考图编辑：POST /images/edits（multipart），提交后同样按任务 id 轮询。
   * 只支持公网图片 URL（供应商服务端需要能取到图），本地文件必须先换成 URL。
   */
  editImage(input: Parameters<ModelGateway['editImageDirect']>[0]): ReturnType<ModelGateway['editImageDirect']> {
    return this.executeOutbound(input.providerId, 'image', () => this.editImageDirect(input), input.signal)
  }

  private async editImageDirect(input: {
    providerId: string
    model: string
    prompt: string
    imageUrl: string
    /** 像素尺寸，如 1024x1024；不传则由供应商决定 */
    size?: string
    quality?: ImageQuality
    background?: 'transparent'
    signal?: AbortSignal
    onTaskCreated?: (taskId: string) => void
    onProgress?: (progress: number) => void
  }): Promise<{
    base64: string
    model: string
    providerId: string
    latencyMs: number
    taskId?: string
    costUsd?: number
    remoteUrl?: string
  }> {
    const provider = this.database.getProvider(input.providerId)
    if (!provider || !provider.enabled) throw new GatewayError('ProviderConfigError', '供应商不存在或已停用')
    if (!provider.capabilities.image) throw new GatewayError('ProviderConfigError', '该供应商未启用图片生成能力')
    const startedAt = performance.now()

    // 即梦 CLI 的图生图只接受本地路径：参考图先落地为临时文件，用完即删
    if (provider.accessMode === 'dreamina-cli') {
      try {
        const reference = await downloadReferenceImage(input.imageUrl)
        try {
          const result = await dreaminaGenerateImage({
            model: input.model,
            prompt: input.prompt,
            ratio: normalizeImageRatio(input.size),
            resolution: dreaminaResolution(undefined, input.quality),
            referenceImagePath: reference.path,
            signal: input.signal,
            onTaskCreated: input.onTaskCreated,
            onProgress: input.onProgress
          })
          await validateCliImage(result.base64)
          const latencyMs = Math.round(performance.now() - startedAt)
          this.database.recordModelCall({
            providerId: provider.id,
            model: input.model,
            latencyMs,
            success: true,
            taskId: result.submitId
          })
          return {
            base64: result.base64,
            model: result.model,
            providerId: provider.id,
            latencyMs,
            taskId: result.submitId,
            remoteUrl: result.remoteUrl
          }
        } finally {
          await reference.cleanup()
        }
      } catch (error) {
        const latencyMs = Math.round(performance.now() - startedAt)
        const normalized = normalizeError(error, undefined, input.signal)
        this.database.recordModelCall({
          providerId: provider.id,
          model: input.model,
          latencyMs,
          success: false,
          errorKind: normalized.kind,
          errorMessage: normalized.message
        })
        throw normalized
      }
    }

    const apiKey = this.keyStore.read(provider.id)
    const editEndpoint = buildApiBase(provider.baseUrl, '/images/edits')
    const pollEndpoint = buildImageEndpoint(provider.baseUrl)

    let taskId: string | undefined
    try {
      const form = new FormData()
      form.set('model', input.model)
      form.set('prompt', input.prompt)
      form.set('image', input.imageUrl)
      form.set('quality', input.quality ?? 'low')
      if (input.size) form.set('size', input.size)
      if (input.background) form.set('background', input.background)
      form.set('n', '1')

      const payload = await this.submitImageOnce(editEndpoint, apiKey, form, IMAGE_SUBMIT_TIMEOUT_MS, input.signal)
      const result = await this.resolveImageSubmission(payload, pollEndpoint, apiKey, input.signal, input.onProgress, id => {
        taskId = id
        input.onTaskCreated?.(id)
      })
      const latencyMs = Math.round(performance.now() - startedAt)
      this.database.recordModelCall({ providerId: provider.id, model: input.model, latencyMs, success: true, costUsd: result.costUsd, taskId })
      return { ...result, model: result.model ?? input.model, providerId: provider.id, latencyMs }
    } catch (error) {
      const normalized = normalizeError(error, editEndpoint, input.signal)
      this.database.recordModelCall({
        providerId: provider.id, model: input.model, latencyMs: Math.round(performance.now() - startedAt),
        success: false, errorKind: normalized.kind, errorMessage: normalized.message, taskId
      })
      throw normalized
    }
  }

  /**
   * 续查已提交的生图任务（应用重启后）。只用任务 id + 供应商配置重新轮询，
   * 完成的直接返回图片数据，由调用层落成资产。
   */
  resumeImageTask(input: Parameters<ModelGateway['resumeImageTaskDirect']>[0]): ReturnType<ModelGateway['resumeImageTaskDirect']> {
    return this.executeOutbound(input.providerId, 'image', () => this.resumeImageTaskDirect(input), input.signal)
  }

  private async resumeImageTaskDirect(input: {
    providerId: string
    model: string
    taskId: string
    signal?: AbortSignal
    onProgress?: (progress: number) => void
  }): Promise<{ base64: string; taskId: string; costUsd?: number; remoteUrl?: string }> {
    const provider = this.database.getProvider(input.providerId)
    if (!provider || !provider.enabled) throw new GatewayError('ProviderConfigError', '供应商不存在或已停用')
    if (!provider.capabilities.image) throw new GatewayError('ProviderConfigError', '该供应商未启用图片生成能力')
    // 即梦 CLI 支持 query_result --submit_id 独立续查（批次 7 收口：重启后 pending 任务可恢复）
    if (provider.accessMode === 'dreamina-cli') {
      const startedAt = performance.now()
      try {
        const result = await dreaminaPollResult({ submitId: input.taskId, model: input.model, signal: input.signal, onProgress: input.onProgress })
        await validateCliImage(result.base64)
        this.database.recordModelCall({
          providerId: provider.id,
          model: input.model,
          latencyMs: Math.round(performance.now() - startedAt),
          success: true,
          taskId: result.submitId
        })
        return { base64: result.base64, taskId: result.submitId, remoteUrl: result.remoteUrl }
      } catch (error) {
        const normalized = normalizeError(error, 'dreamina-cli', input.signal)
        this.database.recordModelCall({
          providerId: provider.id,
          model: input.model,
          latencyMs: Math.round(performance.now() - startedAt),
          success: false,
          errorKind: normalized.kind,
          errorMessage: normalized.message,
          taskId: input.taskId
        })
        throw normalized
      }
    }
    const apiKey = this.keyStore.read(provider.id)
    const endpoint = buildImageEndpoint(provider.baseUrl)
    const startedAt = performance.now()
    try {
      const task = await this.pollImageTask(endpoint, apiKey, input.taskId, input.signal, input.onProgress)
      this.database.recordModelCall({
        providerId: provider.id,
        model: input.model,
        latencyMs: Math.round(performance.now() - startedAt),
        success: true,
        costUsd: task.costUsd,
        taskId: task.taskId
      })
      return task
    } catch (error) {
      const normalized = normalizeError(error, endpoint, input.signal)
      this.database.recordModelCall({
        providerId: provider.id,
        model: input.model,
        latencyMs: Math.round(performance.now() - startedAt),
        success: false,
        errorKind: normalized.kind,
        errorMessage: normalized.message,
        taskId: input.taskId
      })
      throw normalized
    }
  }

  /** 所有会计费的 HTTP 图片提交都只发一次，也不随 307/308 重放 POST。 */
  private async submitImageOnce(
    endpoint: string,
    apiKey: string,
    body: Record<string, unknown> | FormData,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<ImageResponse> {
    const { signal: combined, cleanup } = combineSignals(signal, timeoutMs)
    const multipart = body instanceof FormData
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        redirect: 'manual',
        headers: { Authorization: `Bearer ${apiKey}`, ...(!multipart ? { 'Content-Type': 'application/json' } : {}) },
        body: multipart ? body : JSON.stringify(body),
        signal: combined
      })
      if (response.status >= 300 && response.status < 400) {
        throw new ImageGatewayError('ProviderError', `生图接口返回重定向（HTTP ${response.status}），请核对供应商记录和接口地址；未自动重提`, 'unknown', response.status)
      }
      const text = await response.text()
      if (!response.ok) {
        const detail = safeImageProviderMessage(extractErrorMessage(text), apiKey)
        throw fromHttpError(response.status, detail, undefined, response.headers?.get?.('retry-after'))
      }
      try {
        return parseImageResponse(text)
      } catch {
        throw new ImageGatewayError('ParseError', `生图接口返回无法解析的响应（HTTP ${response.status}）；请核对供应商记录，勿重复提交`, 'unknown', response.status)
      }
    } catch (error) {
      if (error instanceof ImageGatewayError) throw error
      const normalized = toGatewayError(error, endpoint, signal)
      // 只有供应商有明确拒绝响应时才把它作为可人工重试的普通失败，断连与超时都可能已受理。
      if ([400, 401, 403, 404, 405, 413, 415, 422].includes(normalized.status ?? 0) ||
          (normalized.status === 429 && normalized.retryable === false)) throw normalized
      const reason = normalized.status === 429 ? '供应商响应限流（HTTP 429）'
        : normalized.status && normalized.status >= 500 ? `供应商服务异常（HTTP ${normalized.status}）`
        : normalized.kind === 'TimeoutError' ? '供应商响应超时'
        : safeImageProviderMessage(normalized.message, apiKey) ?? '未收到确定结果'
      throw new ImageGatewayError(normalized.kind, `未能确认生图提交结果：${reason}。请先查看供应商任务或账单，未自动重提`, 'unknown', normalized.status)
    } finally {
      cleanup()
    }
  }

  private async resolveImageSubmission(
    payload: ImageResponse,
    endpoint: string,
    apiKey: string,
    signal?: AbortSignal,
    onProgress?: (progress: number) => void,
    onTaskCreated?: (taskId: string) => void
  ): Promise<ImageResult> {
    const taskId = imageTaskId(payload)
    if (taskId) onTaskCreated?.(taskId)
    const status = imageTaskStatus(payload)
    if (isFailedImageStatus(status)) throw failedImageResponse(payload, apiKey)
    if (status === 'expired') throw expiredImageResponse()
    if (payload.error) throw new ImageGatewayError('ProviderError', safeImageProviderMessage(payload.error.message, apiKey) ?? '未能确认图片结果，请先核对供应商记录', 'unknown')
    if ((!status || isCompleteImageStatus(status)) && imageItems(payload).length) {
      try {
        const result = await this.readImageResult(payload, signal)
        return { ...result, taskId, remoteUrl: taskId ? result.remoteUrl : undefined }
      } catch (error) {
        if (isCancelledError(error) || !taskId) throw error
        // 已拿到任务 ID 时优先续查原任务，供应商可能重签下载地址或补回 Base64。
      }
    }
    if (taskId) {
      const result = await this.pollImageTask(endpoint, apiKey, taskId, signal, onProgress)
      return { ...result, model: result.model ?? payload.model, costUsd: result.costUsd ?? imageCost(payload) }
    }
    const detail = safeImageProviderMessage(payload.message, apiKey)
    throw new ImageGatewayError('ParseError', `供应商未返回可用图片或可续查的任务标识${detail ? `：${detail}` : ''}。请核对原任务，勿重复提交`, 'unknown')
  }

  private async readImageResult(data: ImageResponse, signal?: AbortSignal, timeoutMs = IMAGE_FETCH_TIMEOUT_MS): Promise<ImageResult> {
    const items = imageItems(data)
    for (const item of items) {
      if (typeof item.b64_json !== 'string' || !item.b64_json.trim()) continue
      const bytes = Buffer.from(item.b64_json, 'base64')
      if (await hasUsableImage(bytes)) return { base64: bytes.toString('base64'), model: data.model, costUsd: imageCost(data) }
    }
    const url = items.find(item => typeof item.url === 'string' && item.url.trim())?.url?.trim()
    if (!url) {
      throw new ImageGatewayError('ParseError', '供应商未返回可用的 PNG / JPG / WebP 图片数据。未自动重提，请核对原任务', 'unknown')
    }
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      throw new ImageGatewayError('ParseError', '供应商返回的图片地址无效。未自动重提，请核对原任务', 'unknown')
    }
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
      throw new ImageGatewayError('ParseError', '供应商返回的图片地址格式不受支持。未自动重提，请核对原任务', 'unknown')
    }
    const { signal: combined, cleanup } = combineSignals(signal, timeoutMs)
    try {
      // URL 是供应商的成品地址，可能在 CDN。永不把供应商 API Key 带给这个地址。
      const response = await fetch(url, { signal: combined })
      if (!response.ok) {
        const hint = response.status === 401 || response.status === 403
          ? '图片地址拒绝访问或已失效' : '图片地址下载失败'
        throw new ImageGatewayError('NetworkError', `供应商已返回图片地址，但${hint}（HTTP ${response.status}）。未保存图片，请核对原任务，勿重复提交`, 'unknown', response.status)
      }
      const bytes = Buffer.from(await response.arrayBuffer())
      if (!await hasUsableImage(bytes)) {
        throw new ImageGatewayError('ParseError', '供应商返回的图片地址未下载到可识别的图片（PNG / JPG / WebP）。请核对原任务，勿重复提交', 'unknown')
      }
      return { base64: bytes.toString('base64'), remoteUrl: url, model: data.model, costUsd: imageCost(data) }
    } catch (error) {
      if (signal?.aborted) throw new GatewayError('CancelledError', '已取消下载；供应商仍可能已有图片')
      if (error instanceof ImageGatewayError) throw error
      const kind = toGatewayError(error, '', signal).kind
      throw new ImageGatewayError(kind, '供应商已返回图片地址，但下载中断或超时。未保存图片，请核对原任务，勿重复提交', 'unknown')
    } finally {
      cleanup()
    }
  }

  /** 只用 GET 查询原任务，完成后允许有限次拿新地址；永不自动重提生图。 */
  private async pollImageTask(
    endpoint: string,
    apiKey: string,
    taskId: string,
    signal?: AbortSignal,
    onProgress?: (progress: number) => void
  ): Promise<ImageResult & { taskId: string }> {
    if (!isImageTaskId(taskId)) throw new GatewayError('ProviderConfigError', '供应商任务标识无效，无法安全续查')
    const deadline = Date.now() + IMAGE_TASK_TIMEOUT_MS
    let resultChecks = 0
    while (Date.now() < deadline) {
      if (signal?.aborted) throw new GatewayError('CancelledError', '已取消续查；不会取消供应商任务')
      const lookupBudget = Math.max(1, Math.min(IMAGE_FETCH_TIMEOUT_MS, deadline - Date.now()))
      const { signal: combined, cleanup } = combineSignals(signal, lookupBudget)
      let task: ImageResponse
      try {
        const response = await fetch(`${endpoint}/${encodeURIComponent(taskId)}`, {
          headers: { Authorization: `Bearer ${apiKey}` },
          redirect: 'manual',
          signal: combined
        })
        const text = await response.text()
        if (!response.ok) {
          const detail = safeImageProviderMessage(extractErrorMessage(text), apiKey)
          throw fromHttpError(response.status, detail, undefined, response.headers?.get?.('retry-after'))
        }
        try {
          task = parseImageResponse(text)
        } catch {
          throw new GatewayError('ParseError', `供应商任务查询返回异常格式（HTTP ${response.status}）`, response.status)
        }
      } catch (error) {
        const normalized = toGatewayError(error, '', signal)
        if (normalized.kind === 'CancelledError') throw normalized
        const detail = safeImageProviderMessage(normalized.message, apiKey)
        throw new ImageGatewayError(normalized.kind, `原生图任务查询未能确认结果：${detail ?? '供应商查询失败'}。可稍后续查原任务，不会重新生图`, 'unknown', normalized.status)
      } finally {
        cleanup()
      }
      // 轮询结果不能串到其他候选；id 可能是请求标识，明确的 task_id 则应与原任务一致。
      if (task.task_id !== undefined && task.task_id !== taskId) {
        throw new ImageGatewayError('ParseError', '供应商返回的任务标识不匹配，请核对原任务，勿重复提交', 'unknown')
      }
      if (typeof task.progress === 'number' && Number.isFinite(task.progress)) onProgress?.(task.progress)
      const status = imageTaskStatus(task)
      if (isFailedImageStatus(status)) throw failedImageResponse(task, apiKey)
      if (status === 'expired') throw expiredImageResponse()
      if (task.error) throw new ImageGatewayError('ProviderError', safeImageProviderMessage(task.error.message, apiKey) ?? '原任务响应异常，请核对供应商记录', 'unknown')
      if (isCompleteImageStatus(status) || !status && imageItems(task).length > 0) {
        try {
          const result = await this.readImageResult(task, signal, Math.max(1, Math.min(IMAGE_FETCH_TIMEOUT_MS, deadline - Date.now())))
          return { ...result, taskId }
        } catch (error) {
          if (isCancelledError(error)) throw error
          // 有些平台先更新完成状态、后提供产物，或第一次返回过期签名，只多查一次同一任务。
          resultChecks += 1
          if (resultChecks >= 2 || Date.now() + IMAGE_POLL_INTERVAL_MS >= deadline) throw error
        }
      } else if (!status) {
        throw new ImageGatewayError('ParseError', '供应商未返回任务状态或图片，可稍后续查原任务，不会重新生图', 'unknown')
      }
      await sleepWithSignal(Math.min(IMAGE_POLL_INTERVAL_MS, Math.max(0, deadline - Date.now())), signal)
    }
    throw new ImageGatewayError('TimeoutError', '生图任务超过 10 分钟仍未取回图片。可到供应商后台查看或续查原任务，不会重新生图', 'unknown')
  }

  private async requestJsonWithRetry<T>(
    endpoint: string,
    apiKey: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
    timeoutMs = CHAT_TIMEOUT_MS
  ): Promise<T> {
    for (let retries = 0; ; retries += 1) {
      try {
        return await this.requestJsonOnce<T>(endpoint, apiKey, body, signal, timeoutMs)
      } catch (error) {
        const normalized = normalizeError(error, endpoint, signal)
        if (normalized.kind === 'CancelledError') throw normalized
        const delay = retryDelayMs(normalized, retries)
        if (delay === undefined) throw finalRetryError(normalized, retries)
        await sleepWithSignal(delay, signal)
      }
    }
  }

  private async requestJsonOnce<T>(
    endpoint: string,
    apiKey: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
    timeoutMs = CHAT_TIMEOUT_MS
  ): Promise<T> {
    const { signal: combined, cleanup } = combineSignals(signal, timeoutMs)
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(body),
        signal: combined
      })

      const text = await response.text()
      if (!response.ok) {
        throw fromHttpError(response.status, extractErrorMessage(text), endpoint, response.headers?.get?.('retry-after'))
      }
      try {
        return JSON.parse(text) as T
      } catch {
        throw new GatewayError('ParseError', `供应商返回了无法解析的响应（HTTP ${response.status}）`, response.status)
      }
    } catch (error) {
      throw toGatewayError(error, endpoint, signal)
    } finally {
      cleanup()
    }
  }

  /**
   * 流式请求：发送 stream:true，通过 ReadableStream reader 逐行读取 SSE 数据。
   * 每个 `data: {json}` 行解析为 OpenAiStreamChunk，提取 delta.content 调用 onDelta。
   * 超时策略为「空闲超时」：每收到一段数据就重置计时器，只有持续无输出才中断，
   * 避免长文生成被固定的总时长上限掐断。
   */
  private async requestStreamOnce(
    endpoint: string,
    apiKey: string,
    body: Record<string, unknown>,
    onDelta: (delta: string) => void,
    signal?: AbortSignal
  ): Promise<{
    content: string
    finishReason?: string
    promptTokens?: number
    completionTokens?: number
    responseModel?: string
  }> {
    const controller = new AbortController()
    let abortReason: 'idle' | 'total' | '' = ''
    let idleTimer: ReturnType<typeof setTimeout> | undefined
    const resetIdle = (): void => {
      if (idleTimer) clearTimeout(idleTimer)
      idleTimer = setTimeout(() => {
        abortReason = 'idle'
        controller.abort()
      }, STREAM_IDLE_TIMEOUT_MS)
    }
    const totalTimer = setTimeout(() => {
      abortReason = 'total'
      controller.abort()
    }, STREAM_TOTAL_TIMEOUT_MS)
    const onExternalAbort = (): void => controller.abort()
    if (signal) {
      if (signal.aborted) controller.abort()
      else signal.addEventListener('abort', onExternalAbort)
    }
    resetIdle()

    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(body),
        signal: controller.signal
      })

      if (!response.ok) {
        const text = await response.text()
        throw fromHttpError(response.status, extractErrorMessage(text), endpoint, response.headers?.get?.('retry-after'))
      }

      if (!response.body) {
        throw new GatewayError('ParseError', '供应商未返回流式响应体')
      }

      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let content = ''
      let reasoning = ''
      let finishReason: string | undefined
      let promptTokens: number | undefined
      let completionTokens: number | undefined
      let responseModel: string | undefined

      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        resetIdle()
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''
        for (const line of lines) {
          const parsed = parseSseLine(line)
          if (!parsed) continue
          const delta = parsed.choices?.[0]?.delta
          // 推理型模型（GLM-5.3 等）先推 reasoning_content 再推 content。
          // 思考增量绝不能拼进正文（否则思考文本会混入成稿），也不推给 UI 预览；
          // 只有当整条流从未产出正文时，才把 reasoning 兜底当作正文（兼容 reasoning-only 模型）。
          const contentDelta = typeof delta?.content === 'string' ? delta.content : ''
          const reasoningDelta = typeof delta?.reasoning_content === 'string' ? delta.reasoning_content : ''
          if (contentDelta) {
            content += contentDelta
            onDelta(contentDelta)
          } else if (reasoningDelta) {
            reasoning += reasoningDelta
          }
          if (parsed.choices?.[0]?.finish_reason) finishReason = parsed.choices[0].finish_reason
          if (parsed.model) responseModel = parsed.model
          if (parsed.usage) {
            promptTokens = parsed.usage.prompt_tokens
            completionTokens = parsed.usage.completion_tokens
          }
        }
      }

      // 处理缓冲区中可能残留的最后一行
      const tail = parseSseLine(buffer)
      if (tail) {
        const tailDelta = tail.choices?.[0]?.delta
        const tailContent = typeof tailDelta?.content === 'string' ? tailDelta.content : ''
        const tailReasoning = typeof tailDelta?.reasoning_content === 'string' ? tailDelta.reasoning_content : ''
        if (tailContent) { content += tailContent; onDelta(tailContent) } else if (tailReasoning) { reasoning += tailReasoning }
        if (tail.choices?.[0]?.finish_reason) finishReason = tail.choices[0].finish_reason
      }

      if (!content && ['length', 'max_tokens'].includes(finishReason?.toLowerCase() ?? '')) {
        // 同一预算回退非流式只会再次耗时和消耗额度，明确交给用户调整设置。
        const error = new GatewayError('ParseError', '模型在输出上限内未输出正文（被长度截断）：请调大模型输出上限或精简输入后重试')
        error.outputTruncated = true
        error.retryable = false
        throw error
      }
      if (!content && reasoning) {
        return { content: reasoning.trim(), finishReason, promptTokens, completionTokens, responseModel }
      }
      return { content, finishReason, promptTokens, completionTokens, responseModel }
    } catch (error) {
      throw toStreamError(error, endpoint, signal, abortReason)
    } finally {
      if (idleTimer) clearTimeout(idleTimer)
      clearTimeout(totalTimer)
      if (signal) signal.removeEventListener('abort', onExternalAbort)
    }
  }
}

function resolveModel(
  models: Array<{ enabled: boolean; modelId: string; isDefault: boolean; kind?: string; params?: Record<string, unknown> }>,
  requested?: string
): { modelId: string; params?: Record<string, unknown> } {
  // 默认回落只认文本模型：同一供应商可同时挂文本与生图模型，两类各有一个默认，
  // 对话请求绝不能落到生图模型上；显式指定 modelId 时则尊重调用方选择。
  const selected = requested?.trim()
    ? models.find((model) => model.enabled && model.modelId === requested.trim())
    : models.find((model) => model.enabled && model.isDefault && (model.kind ?? 'text') === 'text')
      ?? models.find((model) => model.enabled && (model.kind ?? 'text') === 'text')
  if (!selected) {
    throw new GatewayError(
      'ProviderConfigError',
      requested ? '所选模型不存在或已停用' : '该供应商没有可用的默认文本模型'
    )
  }
  return selected
}

/**
 * 合并模型级请求参数。豆包 seed 系列默认开启思考：实测单句回答 1577 token、
 * 首字 12.7 秒；关闭后 1.85 秒 / 39 token。用户没有显式指定思考参数时默认关闭。
 */
export function resolveChatParams(model: string, params?: Record<string, unknown>): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...(params ?? {}) }
  // 传输层字段不允许被模型参数覆盖：否则一次配置就能把请求发到别的模型/丢消息
  for (const key of ['model', 'messages', 'stream']) delete merged[key]
  const explicit = 'thinking' in merged || 'reasoning_effort' in merged
  if (!explicit && /^doubao-seed/i.test(model)) merged.thinking = { type: 'disabled' }
  return merged
}

/**
 * 将外部取消信号与内部超时合并为一个 signal。
 * 返回 cleanup 用于移除监听与清掉计时器。
 */
function combineSignals(signal: AbortSignal | undefined, timeoutMs: number): { signal: AbortSignal; cleanup(): void } {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const onAbort = (): void => controller.abort()
  if (signal) {
    if (signal.aborted) controller.abort()
    else signal.addEventListener('abort', onAbort)
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onAbort)
    }
  }
}

function toGatewayError(error: unknown, endpoint: string, externalSignal?: AbortSignal): GatewayError {
  if (externalSignal?.aborted) return new GatewayError('CancelledError', '已取消本次请求')
  if (error instanceof GatewayError) return error
  return normalizeError(error, endpoint)
}

function toStreamError(
  error: unknown,
  endpoint: string,
  externalSignal: AbortSignal | undefined,
  abortReason: 'idle' | 'total' | ''
): GatewayError {
  if (externalSignal?.aborted) return new GatewayError('CancelledError', '已取消本次生成')
  if (abortReason === 'idle') {
    return new GatewayError('TimeoutError', `流式响应已 ${STREAM_IDLE_TIMEOUT_MS / 1000} 秒没有新内容，连接可能中断，请重试`)
  }
  if (abortReason === 'total') {
    return new GatewayError('TimeoutError', `本次生成总时长超过 ${STREAM_TOTAL_TIMEOUT_MS / 60_000} 分钟被中止，请换用更快的模型或减少生成数量`)
  }
  if (error instanceof GatewayError) return error
  return normalizeError(error, endpoint)
}

function buildChatEndpoint(baseUrl: string): string {
  return `${buildApiBase(baseUrl, '/chat/completions')}`
}

async function validateCliImage(base64: string): Promise<void> {
  if (!await hasUsableImage(Buffer.from(base64, 'base64'))) {
    throw new ImageGatewayError('ParseError', '即梦没有返回可识别的图片，请核对原任务，勿重复提交', 'unknown')
  }
}

function failedImageResponse(payload: ImageResponse, apiKey: string): ImageGatewayError {
  const detail = safeImageProviderMessage(payload.error?.message ?? payload.message, apiKey)
  return new ImageGatewayError('ProviderError', `生图任务失败：${detail ?? '供应商确认任务失败或已取消'}`, 'failed')
}

function expiredImageResponse(): ImageGatewayError {
  return new ImageGatewayError('ProviderError', '供应商的原任务记录已过期，无法确认是否已生成。请核对供应商任务或账单，未自动重提', 'unknown')
}

function buildImageEndpoint(baseUrl: string): string {
  return `${buildApiBase(baseUrl, '/images/generations')}`
}

function buildApiBase(baseUrl: string, path: string): string {
  let url: URL
  try {
    url = new URL(baseUrl)
  } catch {
    throw new GatewayError('ProviderConfigError', 'Base URL 格式不正确')
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new GatewayError('ProviderConfigError', 'Base URL 只允许 HTTP 或 HTTPS')
  }
  // 用户可能直接粘贴完整对话端点（以 /chat/completions 结尾），自动去掉避免拼接出双重路径
  const normalized = baseUrl.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '')
  return `${normalized}${path}`
}

function fromHttpError(status: number, message?: string, endpoint?: string, retryAfterHeader?: string | null): GatewayError {
  const safeMessage = message?.slice(0, 300)
  const hint = endpoint ? `（接口：${endpoint}）` : ''
  if (status === 401 || status === 403) {
    return new GatewayError(
      'AuthError',
      `密钥无效或无权访问该模型（HTTP ${status}）。请检查 API Key 是否正确、是否有该模型的调用权限${hint}。${safeMessage ?? ''}`,
      status
    )
  }
  if (status === 404) {
    return new GatewayError(
      'ProviderError',
      `接口地址或模型不存在（HTTP 404）。请检查接口地址是否需要以 /v1 结尾、模型标识是否拼写正确${hint}。${safeMessage ?? ''}`,
      status
    )
  }
  if (status === 429) {
    const error = new GatewayError(
      'RateLimitError',
      `请求过于频繁或额度不足（HTTP 429），请稍后重试或检查账户余额${hint}。${safeMessage ?? ''}`,
      status
    )
    error.retryAfterMs = parseRetryAfterMs(retryAfterHeader)
    // 额度或余额耗尽同样返回 429，但重试没有意义：直接失败，让用户去充值或换模型
    if (QUOTA_EXHAUSTED_PATTERN.test(message ?? '')) error.retryable = false
    return error
  }
  if (status >= 500) {
    const error = new GatewayError(
      'NetworkError',
      `供应商服务暂时不可用（HTTP ${status}），通常是上游故障，请稍后重试${hint}。${safeMessage ?? ''}`,
      status
    )
    error.retryAfterMs = parseRetryAfterMs(retryAfterHeader)
    return error
  }
  return new GatewayError('ProviderError', `供应商返回 HTTP ${status}${hint}。${safeMessage ?? ''}`, status)
}

function normalizeError(error: unknown, endpoint?: string, externalSignal?: AbortSignal): GatewayError {
  if (error instanceof GatewayError) return error
  if (externalSignal?.aborted) return new GatewayError('CancelledError', '已取消本次生成')
  const host = (() => {
    if (!endpoint) return ''
    try {
      return new URL(endpoint).host
    } catch {
      return ''
    }
  })()
  if (error instanceof DOMException && error.name === 'AbortError') {
    return new GatewayError('TimeoutError', `请求超时${host ? `（${host}）` : ''}：供应商长时间未响应，请重试或换用更快的模型`)
  }
  if (error instanceof TypeError && /fetch failed/i.test(error.message)) {
    const cause = (error as { cause?: { code?: string; message?: string } }).cause
    const code = cause?.code ?? ''
    if (/ENOTFOUND|EAI_AGAIN/.test(code)) {
      return new GatewayError('NetworkError', `无法解析接口域名${host ? `（${host}）` : ''}：请检查接口地址拼写、本机网络或代理设置`)
    }
    if (/ECONNREFUSED/.test(code)) {
      return new GatewayError('NetworkError', `连接被拒绝${host ? `（${host}）` : ''}：目标服务未开放或端口不正确`)
    }
    if (/ETIMEDOUT|ECONNRESET|EPIPE/.test(code)) {
      return new GatewayError('NetworkError', `网络连接中断或超时${host ? `（${host}）` : ''}：请检查本机网络、代理或防火墙`)
    }
    if (/CERT|TLS|SSL/i.test(code)) {
      return new GatewayError('NetworkError', `TLS 证书校验失败${host ? `（${host}）` : ''}：请检查系统时间与证书配置`)
    }
    return new GatewayError('NetworkError', `无法连接到接口地址${host ? `（${host}）` : ''}${code ? `（${code}）` : ''}，请检查网络或代理设置`)
  }
  const message = error instanceof Error ? error.message : '未知网络错误'
  return new GatewayError('NetworkError', message)
}

function shouldRetry(error: GatewayError): boolean {
  if (error.retryable === false) return false
  const retryable: GatewayErrorKind[] = ['RateLimitError', 'TimeoutError', 'NetworkError']
  return retryable.includes(error.kind)
}

/** 单次重试等待上限：供应商要求等得更久时不再自动重试，直接把需要等待的时长告诉用户 */
const MAX_RETRY_WAIT_MS = 60_000

/** 额度或余额耗尽（同样返回 429）的典型报文：这类错误重试没有意义 */
const QUOTA_EXHAUSTED_PATTERN = /insufficient[_\s-]?quota|exceeded your current quota|insufficient[_\s-]?balance|billing details|余额不足|欠费/i

/** 解析 Retry-After：支持秒数与 HTTP 日期两种写法；无法解析返回 undefined */
export function parseRetryAfterMs(value: string | null | undefined, now: number = Date.now()): number | undefined {
  const text = value?.trim()
  if (!text) return undefined
  if (/^\d+(\.\d+)?$/.test(text)) return Math.round(Number(text) * 1000)
  const at = Date.parse(text)
  return Number.isNaN(at) ? undefined : Math.max(0, at - now)
}

/**
 * 第 retries+1 次重试前的等待时长；返回 undefined 表示不再重试（Req 9.3–9.5）。
 * - 429 与 5xx：最多重试 5 次；有 Retry-After 按它等（超过 60 秒则不再重试），否则指数退避加抖动，单次不超过 60 秒。
 * - 超时与连接类网络错误：沿用原来的最多 2 次，避免地址填错时长时间空等。
 * - 明确不可重试（如额度耗尽）与其他错误：不重试。
 */
export function retryDelayMs(error: GatewayError, retries: number, random: () => number = Math.random): number | undefined {
  if (!shouldRetry(error)) return undefined
  const transient = error.kind === 'RateLimitError' || (error.status !== undefined && error.status >= 500)
  if (retries >= (transient ? 5 : 2)) return undefined
  if (error.retryAfterMs !== undefined) return error.retryAfterMs <= MAX_RETRY_WAIT_MS ? Math.max(0, error.retryAfterMs) : undefined
  const baseMs = error.kind === 'RateLimitError' ? 2_000 : transient ? 1_000 : 500
  const exponential = Math.min(MAX_RETRY_WAIT_MS, baseMs * 2 ** retries)
  return Math.min(MAX_RETRY_WAIT_MS, Math.round(exponential / 2 + random() * (exponential / 2)))
}

/** 重试用尽或被要求长时间等待时，给限流错误补上「限流失败，可稍后重试」的说明（Req 9.6） */
function finalRetryError(error: GatewayError, retries: number): GatewayError {
  if (error.kind !== 'RateLimitError' || error.retryable === false) return error
  const detail = error.retryAfterMs !== undefined && error.retryAfterMs > MAX_RETRY_WAIT_MS
    ? `供应商要求约 ${Math.ceil(error.retryAfterMs / 1000)} 秒后再试，`
    : retries > 0 ? `已自动重试 ${retries} 次，` : ''
  const wrapped = new GatewayError('RateLimitError', `限流失败，${detail}可稍后重试。${error.message}`, error.status)
  wrapped.retryAfterMs = error.retryAfterMs
  return wrapped
}

/** 可取消的等待：取消时立即以 CancelledError 结束（Req 9.7） */
function sleepWithSignal(milliseconds: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new GatewayError('CancelledError', '已取消本次生成'))
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(new GatewayError('CancelledError', '已取消本次生成'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, Math.max(0, milliseconds))
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * 同步像素制生图端点尺寸归一化（如 api.999555999.com/v1）：
 * 仅允许 1024x1024 / 1536x1024 / 1024x1536，严禁发 2048（会被上游以无关的 content_policy_violation 拒绝）。
 */
export function resolveSyncPixelImageSize(ratio?: string, size?: string): '1024x1024' | '1536x1024' | '1024x1536' {
  const candidates = [size?.trim(), ratio?.trim()].filter((v): v is string => Boolean(v))
  for (const raw of candidates) {
    const pixel = raw.match(/^(\d{2,5})\s*[x×]\s*(\d{2,5})$/i)
    if (pixel) {
      const w = Number(pixel[1])
      const h = Number(pixel[2])
      if (w > h) return '1536x1024'
      if (h > w) return '1024x1536'
      return '1024x1024'
    }
    const r = raw.match(/^(\d{1,2})\s*:\s*(\d{1,2})$/)
    if (r) {
      const w = Number(r[1])
      const h = Number(r[2])
      if (w > h) return '1536x1024'
      if (h > w) return '1024x1536'
      return '1024x1024'
    }
  }
  return '1024x1024'
}

/**
 * 生图尺寸统一换算成比例：比例制接口只认 `16:9` 这类值；
 * 像素尺寸（`1024x1024`）换算成最简比例，避免把像素值原样发给比例制供应商。
 */
export function normalizeImageRatio(value?: string): string | undefined {
  const raw = value?.trim()
  if (!raw) return undefined
  const ratio = raw.match(/^(\d{1,2})\s*:\s*(\d{1,2})$/)
  if (ratio) return `${Number(ratio[1])}:${Number(ratio[2])}`
  const pixel = raw.match(/^(\d{2,5})\s*[x×]\s*(\d{2,5})$/i)
  if (!pixel) return undefined
  const width = Number(pixel[1])
  const height = Number(pixel[2])
  const divisor = greatestCommonDivisor(width, height) || 1
  return `${Math.round(width / divisor)}:${Math.round(height / divisor)}`
}

function greatestCommonDivisor(a: number, b: number): number {
  return b === 0 ? a : greatestCommonDivisor(b, a % b)
}

/** 即梦分辨率档位：图片硬下限 2k；仅在分辨率或质量显式要求高档时升 4k */
function dreaminaResolution(resolution?: string, quality?: string): '2k' | '4k' {
  if (resolution === '4k') return '4k'
  if (quality === 'high' || quality === 'xhigh' || quality === 'max') return '4k'
  return '2k'
}

/**
 * 兼容不同供应商的错误体：OpenAI 用 `{error:{message}}`，ToAPIs 用顶层 `{code,message}`。
 * 只读 `error.message` 会把这些供应商的真实原因吞掉，用户只能看到 HTTP 400。
 */
export function extractErrorMessage(text: string): string | undefined {
  try {
    const body = JSON.parse(text) as {
      error?: { message?: string }
      message?: string
      msg?: string
      ResponseMetadata?: { Error?: { Message?: string } }
    }
    return body.error?.message ?? body.message ?? body.msg ?? body.ResponseMetadata?.Error?.Message
  } catch {
    return undefined
  }
}

/** 判断文本是否为可直接解析的 JSON（用于决定是否需要绕开 json_object 约束重试） */
function isWellFormedJson(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return false
  try {
    JSON.parse(trimmed)
    return true
  } catch {
    return false
  }
}

/**
 * 解析一行 SSE 数据。返回 null 表示跳过（空行、注释行、`data: [DONE]` 或 JSON 解析失败）。
 */
function parseSseLine(line: string): OpenAiStreamChunk | null {
  const trimmed = line.trim()
  if (!trimmed.startsWith('data:')) return null
  const data = trimmed.slice(5).trim()
  if (!data || data === '[DONE]') return null
  try {
    return JSON.parse(data) as OpenAiStreamChunk
  } catch {
    return null
  }
}

/** 请求自带的取消信号与调用选项里的信号合并：任一触发即取消，保证 UnifiedRequest.signal 全程生效 */
function withRequestSignal<T extends ChatOptions>(request: UnifiedRequest, options: T | undefined): T | undefined {
  if (!request.signal) return options
  if (!options?.signal) return { ...(options ?? {}), signal: request.signal } as T
  if (options.signal === request.signal) return options
  return { ...options, signal: AbortSignal.any([options.signal, request.signal]) }
}

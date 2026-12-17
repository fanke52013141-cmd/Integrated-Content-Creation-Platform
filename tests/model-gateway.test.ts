import { afterEach, describe, expect, it, vi } from 'vitest'
import { ModelGateway, extractErrorMessage, normalizeImageRatio, resolveChatParams } from '../src/main/gateway/model-gateway.js'
import { callModelWithFallback } from '../src/main/gateway/stream-helper.js'
import { pixelSizeForRatio } from '../src/main/gateway/image-sizing.js'
import type { AppDatabase } from '../src/main/database.js'
import type { KeyStore } from '../src/main/security/key-store.js'
import type { ProviderSummary } from '../src/shared/contracts.js'

// 构造一个启用了 chat 能力的供应商，默认模型 moliu-test-model。
function makeProvider(overrides: Partial<Omit<ProviderSummary, 'verification'>> = {}): ProviderSummary {
  return {
    id: 'provider-1',
    displayName: '本地测试供应商',
    protocol: 'openai-compatible',
    baseUrl: 'http://127.0.0.1:9999/v1',
    defaultModel: 'moliu-test-model',
    enabled: true,
    isRelay: false,
    capabilities: { chat: true, jsonMode: true, streaming: false, vision: false, image: false },
    models: [
      {
        id: 'model-1', providerId: 'provider-1', modelId: 'moliu-test-model',
        displayName: 'Test Model', reasoningVariants: [], isDefault: true, enabled: true,
        createdAt: '', updatedAt: ''
      }
    ],
    hasApiKey: true,
    verification: { configured: true, verified: false, stale: false },
    createdAt: '', updatedAt: '',
    ...overrides
  }
}

function makeGateway(provider: ProviderSummary) {
  const database = {
    getProvider: vi.fn(() => provider),
    recordModelCall: vi.fn()
  } as unknown as AppDatabase
  const keyStore = { read: vi.fn(() => 'test-api-key') } as unknown as KeyStore
  return { gateway: new ModelGateway(database, keyStore), database, keyStore }
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' }
  })
}

function okResponse(content: string, model = 'moliu-test-model'): Response {
  return jsonResponse({
    model,
    choices: [{ message: { content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 12, completion_tokens: 34 }
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('ModelGateway.chat - 正常路径 (GW-01/GW-04)', () => {
  it('does not expose unfinished reasoning as the answer when the output budget is exhausted', async () => {
    const { gateway } = makeGateway(makeProvider())
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({
      choices: [{ message: { content: '', reasoning_content: '内部推理尚未完成' }, finish_reason: 'length' }]
    })))
    await expect(gateway.chat({ providerId: 'provider-1', messages: [{ role: 'user', content: 'hi' }] }))
      .rejects.toMatchObject({ kind: 'ParseError', message: expect.stringContaining('未输出正文') })
  })

  it('strict one-shot chat does not treat reasoning as a structured answer and preserves an explicit cutoff', async () => {
    const { gateway } = makeGateway(makeProvider())
    const fetchMock = vi.fn(async () => jsonResponse({
      choices: [{
        message: { content: '', reasoning_content: '{"results":[{"index":1,"fit":"高","reason":"仅是草稿"}]}' },
        finish_reason: 'length'
      }]
    }))
    vi.stubGlobal('fetch', fetchMock)
    const result = await gateway.chat({ providerId: 'provider-1', jsonMode: true, messages: [{ role: 'user', content: 'test' }] },
      { singleAttempt: true, assistantContentOnly: true })
    expect(result.content).toBe('')
    expect(result.finishReason).toBe('length')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('strict one-shot chat rejects empty assistant content with no explicit finish issue without inventing a refusal', async () => {
    const { gateway } = makeGateway(makeProvider())
    const fetchMock = vi.fn(async () => jsonResponse({
      choices: [{ message: { content: null, reasoning_content: '{"results":[]}' }, finish_reason: 'stop' }]
    }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(gateway.chat({ providerId: 'provider-1', messages: [{ role: 'user', content: 'test' }] },
      { singleAttempt: true, assistantContentOnly: true })).rejects.toMatchObject({ kind: 'ParseError' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('does not issue a second request after a reasoning-only stream exhausts its budget', async () => {
    const provider = makeProvider({ capabilities: { chat: true, jsonMode: false, streaming: true, vision: false, image: false } })
    const { gateway } = makeGateway(provider)
    const sse = [
      'data: {"choices":[{"delta":{"reasoning_content":"思考中"}}]}',
      'data: {"choices":[{"delta":{},"finish_reason":"length"}]}',
      'data: [DONE]', ''
    ].join('\n')
    const fetchMock = vi.fn(async () => new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(callModelWithFallback(gateway, {
      providerId: 'provider-1', messages: [{ role: 'user', content: 'hi' }]
    }, { onDelta: vi.fn() })).rejects.toMatchObject({ kind: 'ParseError', message: expect.stringContaining('输出上限') })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('OpenAI-compatible 协议返回 content / usage / finish_reason', async () => {
    const provider = makeProvider()
    const { gateway } = makeGateway(provider)
    vi.stubGlobal('fetch', vi.fn(async () => okResponse('hello world')))

    const result = await gateway.chat({
      providerId: 'provider-1',
      messages: [{ role: 'user', content: 'hi' }]
    })

    expect(result.content).toBe('hello world')
    expect(result.model).toBe('moliu-test-model')
    expect(result.finishReason).toBe('stop')
    expect(result.promptTokens).toBe(12)
    expect(result.completionTokens).toBe(34)
    expect(result.latencyMs).toBeGreaterThanOrEqual(0)
    expect(result.jsonModeSimulated).toBe(false)
    expect(result.extractionMatched).toBe(false)
  })

  it('中转站自定义 base_url（isRelay）走同一路径', async () => {
    const provider = makeProvider({
      id: 'relay-1', isRelay: true,
      baseUrl: 'http://relay.example/v1'
    })
    const { gateway } = makeGateway(provider)
    const fetchMock = vi.fn(async () => okResponse('relay-ok', 'relay-model'))
    vi.stubGlobal('fetch', fetchMock)

    const result = await gateway.chat({
      providerId: 'relay-1', messages: [{ role: 'user', content: 'hi' }]
    })

    expect(result.content).toBe('relay-ok')
    // 端点必须拼接 /chat/completions
    const calledUrl = String((fetchMock.mock.calls as unknown[][])[0][0])
    expect(calledUrl).toBe('http://relay.example/v1/chat/completions')
  })
})

describe('ModelGateway.chat - extractBlock 集成 (GW-05/GW-06)', () => {
  it('截取指定标签的最后一个块', async () => {
    const provider = makeProvider()
    const { gateway } = makeGateway(provider)
    vi.stubGlobal('fetch', vi.fn(async () => okResponse(
      '前缀噪音<账号定位>第一版</账号定位>正文<账号定位>第二版</账号定位>后缀'
    )))

    const result = await gateway.chat({
      providerId: 'provider-1',
      messages: [{ role: 'user', content: 'hi' }],
      extractBlock: { tag: '账号定位' }
    })

    expect(result.extractionMatched).toBe(true)
    expect(result.extracted).toBe('第二版')
    // 原文 content 仍保留完整响应
    expect(result.content).toContain('前缀噪音')
  })

  it('未匹配标签时 matched=false 且 extracted=undefined，兜底用原文不崩', async () => {
    const provider = makeProvider()
    const { gateway } = makeGateway(provider)
    vi.stubGlobal('fetch', vi.fn(async () => okResponse('模型没按格式返回，纯文本')))

    const result = await gateway.chat({
      providerId: 'provider-1',
      messages: [{ role: 'user', content: 'hi' }],
      extractBlock: { tag: '账号定位' }
    })

    expect(result.extractionMatched).toBe(false)
    expect(result.extracted).toBeUndefined()
    expect(result.content).toBe('模型没按格式返回，纯文本')
  })
})

describe('ModelGateway.chat - 能力协商拦截 (GW-07)', () => {
  it('供应商 chat 能力关闭时直接抛 ProviderConfigError', async () => {
    const provider = makeProvider({ capabilities: { chat: false, jsonMode: false, streaming: false, vision: false, image: false } })
    const { gateway, database } = makeGateway(provider)
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    await expect(gateway.chat({
      providerId: 'provider-1', messages: [{ role: 'user', content: 'hi' }]
    })).rejects.toMatchObject({ kind: 'ProviderConfigError' })

    expect(fetchMock).not.toHaveBeenCalled()
    expect((database.recordModelCall as any).mock.calls).toHaveLength(0)
  })

  it('供应商不存在时抛 ProviderConfigError', async () => {
    const provider = makeProvider()
    const { gateway, database } = makeGateway(provider)
    ;(database.getProvider as any).mockReturnValueOnce(null)
    vi.stubGlobal('fetch', vi.fn())

    await expect(gateway.chat({
      providerId: 'missing', messages: [{ role: 'user', content: 'hi' }]
    })).rejects.toMatchObject({ kind: 'ProviderConfigError' })
  })

  it('指定模型不存在或已停用时抛 ProviderConfigError', async () => {
    const provider = makeProvider()
    const { gateway } = makeGateway(provider)
    vi.stubGlobal('fetch', vi.fn())

    await expect(gateway.chat({
      providerId: 'provider-1', model: 'unknown-model',
      messages: [{ role: 'user', content: 'hi' }]
    })).rejects.toMatchObject({ kind: 'ProviderConfigError' })
  })
})

describe('ModelGateway.chat - json_mode 回退 (GW-08)', () => {
  it('provider 不支持 jsonMode 时模拟实现：body 不含 response_format 且响应标注 jsonModeSimulated', async () => {
    const provider = makeProvider({ capabilities: { chat: true, jsonMode: false, streaming: false, vision: false, image: false } })
    const { gateway } = makeGateway(provider)
    let capturedBody: any
    vi.stubGlobal('fetch', vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      capturedBody = JSON.parse(init!.body as string)
      return okResponse('{"title":"测试"}')
    }))

    const result = await gateway.chat({
      providerId: 'provider-1',
      messages: [{ role: 'user', content: 'hi' }],
      jsonMode: true
    })

    expect(result.jsonModeSimulated).toBe(true)
    expect(capturedBody.response_format).toBeUndefined()
  })

  it('provider 支持 jsonMode 时原生实现：body 含 response_format 且无模拟标志', async () => {
    const provider = makeProvider()
    const { gateway } = makeGateway(provider)
    let capturedBody: any
    vi.stubGlobal('fetch', vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      capturedBody = JSON.parse(init!.body as string)
      return okResponse('{"title":"测试"}')
    }))

    const result = await gateway.chat({
      providerId: 'provider-1',
      messages: [{ role: 'user', content: 'hi' }],
      jsonMode: true
    })

    expect(result.jsonModeSimulated).toBe(false)
    expect(capturedBody.response_format).toEqual({ type: 'json_object' })
  })
})

describe('ModelGateway.chat - 重试策略 (GW-09/GW-10)', () => {
  it('5xx 错误按指数退避自动重试，恢复后成功', async () => {
    const provider = makeProvider()
    const { gateway, database } = makeGateway(provider)
    let attempts = 0
    vi.stubGlobal('fetch', vi.fn(async () => {
      attempts += 1
      if (attempts < 3) return jsonResponse({ error: { message: '内部错误' } }, 500)
      return okResponse('第三次成功')
    }))
    vi.useFakeTimers()
    // 5xx 退避：第 1 次 ≤1s、第 2 次 ≤2s，需要推进 fake timers
    const chatPromise = gateway.chat({
      providerId: 'provider-1', messages: [{ role: 'user', content: 'hi' }]
    })
    await vi.advanceTimersByTimeAsync(5_000)
    const result = await chatPromise

    expect(attempts).toBe(3)
    expect(result.content).toBe('第三次成功')
    // 失败两次、成功一次都应记录
    const calls = (database.recordModelCall as any).mock.calls
    expect(calls.filter((c: any[]) => c[0].success === false)).toHaveLength(0) // 失败中间态不记录，仅最终态
    expect(calls.filter((c: any[]) => c[0].success === true)).toHaveLength(1)
  })

  it('429 限流重试成功', async () => {
    const provider = makeProvider()
    const { gateway } = makeGateway(provider)
    let attempts = 0
    vi.stubGlobal('fetch', vi.fn(async () => {
      attempts += 1
      if (attempts === 1) return jsonResponse({ error: { message: '限流' } }, 429)
      return okResponse('限流后成功')
    }))
    vi.useFakeTimers()
    const chatPromise = gateway.chat({
      providerId: 'provider-1', messages: [{ role: 'user', content: 'hi' }]
    })
    // 429 无 Retry-After 时首次退避 ≤2s
    await vi.advanceTimersByTimeAsync(3_000)
    const result = await chatPromise

    expect(attempts).toBe(2)
    expect(result.content).toBe('限流后成功')
  })

  it('401 鉴权失败不重试，直接抛 AuthError', async () => {
    const provider = makeProvider()
    const { gateway, database } = makeGateway(provider)
    let attempts = 0
    vi.stubGlobal('fetch', vi.fn(async () => {
      attempts += 1
      return jsonResponse({ error: { message: 'Invalid API Key' } }, 401)
    }))

    await expect(gateway.chat({
      providerId: 'provider-1', messages: [{ role: 'user', content: 'hi' }]
    })).rejects.toMatchObject({ kind: 'AuthError', status: 401 })

    expect(attempts).toBe(1)
    // 失败应记录到 model_calls
    const calls = (database.recordModelCall as any).mock.calls
    expect(calls).toHaveLength(1)
    expect(calls[0][0]).toMatchObject({ success: false, errorKind: 'AuthError' })
  })

  it('404 错误不重试', async () => {
    const provider = makeProvider()
    const { gateway } = makeGateway(provider)
    let attempts = 0
    vi.stubGlobal('fetch', vi.fn(async () => {
      attempts += 1
      return jsonResponse({ error: { message: 'Not Found' } }, 404)
    }))

    await expect(gateway.chat({
      providerId: 'provider-1', messages: [{ role: 'user', content: 'hi' }]
    })).rejects.toMatchObject({ kind: 'ProviderError' })

    expect(attempts).toBe(1)
  })

  it('连续 5xx：自动重试 5 次后放弃，抛 NetworkError', async () => {
    const provider = makeProvider()
    const { gateway, database } = makeGateway(provider)
    let attempts = 0
    vi.stubGlobal('fetch', vi.fn(async () => {
      attempts += 1
      return jsonResponse({ error: { message: '内部错误' } }, 503)
    }))
    vi.useFakeTimers()
    // 提前捕获避免 fake timer 推进期间的 unhandled rejection 噪声
    const caught = gateway.chat({
      providerId: 'provider-1', messages: [{ role: 'user', content: 'hi' }]
    }).catch((error) => error)
    // 5 次退避合计 ≤ 1+2+4+8+16 = 31s
    await vi.advanceTimersByTimeAsync(40_000)
    const error = await caught
    expect(error).toMatchObject({ kind: 'NetworkError' })

    expect(attempts).toBe(6)
    const calls = (database.recordModelCall as any).mock.calls
    expect(calls).toHaveLength(1)
    expect(calls[0][0]).toMatchObject({ success: false, errorKind: 'NetworkError' })
  })
})

describe('ModelGateway.chat - 超时 (GW-12)', () => {
  it('AbortController 触发后归一化为 TimeoutError 并进入重试', async () => {
    const provider = makeProvider()
    const { gateway } = makeGateway(provider)
    let attempts = 0
    vi.stubGlobal('fetch', vi.fn(async () => {
      attempts += 1
      if (attempts < 3) throw Object.assign(new DOMException('aborted', 'AbortError'))
      return okResponse('第三次未超时')
    }))
    vi.useFakeTimers()
    const chatPromise = gateway.chat({
      providerId: 'provider-1', messages: [{ role: 'user', content: 'hi' }]
    })
    await vi.advanceTimersByTimeAsync(10_000)
    const result = await chatPromise

    expect(attempts).toBe(3)
    expect(result.content).toBe('第三次未超时')
  })
})

describe('ModelGateway.chat - 用量记录 (GW-14)', () => {
  it('成功调用记录 latency / tokens / success=true', async () => {
    const provider = makeProvider()
    const { gateway, database } = makeGateway(provider)
    vi.stubGlobal('fetch', vi.fn(async () => okResponse('ok')))

    await gateway.chat({
      providerId: 'provider-1', messages: [{ role: 'user', content: 'hi' }]
    })

    const call = (database.recordModelCall as any).mock.calls[0][0]
    expect(call).toMatchObject({
      providerId: 'provider-1',
      model: 'moliu-test-model',
      success: true,
      promptTokens: 12,
      completionTokens: 34
    })
    expect(call.latencyMs).toBeGreaterThanOrEqual(0)
    expect(call.errorKind).toBeUndefined()
  })

  it('空内容响应抛 ParseError 并记录 success=false', async () => {
    const provider = makeProvider()
    const { gateway, database } = makeGateway(provider)
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({
      model: 'moliu-test-model',
      choices: [{ message: { content: '   ' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 5, completion_tokens: 0 }
    })))

    await expect(gateway.chat({
      providerId: 'provider-1', messages: [{ role: 'user', content: 'hi' }]
    })).rejects.toMatchObject({ kind: 'ParseError' })

    const call = (database.recordModelCall as any).mock.calls[0][0]
    expect(call.success).toBe(false)
    expect(call.errorKind).toBe('ParseError')
  })

  it('非 JSON 响应抛 ParseError', async () => {
    const provider = makeProvider()
    const { gateway } = makeGateway(provider)
    vi.stubGlobal('fetch', vi.fn(async () => new Response('not json', {
      status: 200, headers: { 'content-type': 'text/plain' }
    })))

    await expect(gateway.chat({
      providerId: 'provider-1', messages: [{ role: 'user', content: 'hi' }]
    })).rejects.toMatchObject({ kind: 'ParseError' })
  })
})

describe('ModelGateway.chat - 端点构建边界', () => {
  it('Base URL 非法时抛 ProviderConfigError', async () => {
    const provider = makeProvider({ baseUrl: 'not-a-url' })
    const { gateway } = makeGateway(provider)
    vi.stubGlobal('fetch', vi.fn())

    await expect(gateway.chat({
      providerId: 'provider-1', messages: [{ role: 'user', content: 'hi' }]
    })).rejects.toMatchObject({ kind: 'ProviderConfigError' })
  })

  it('Base URL 末尾斜杠被规范化', async () => {
    const provider = makeProvider({ baseUrl: 'http://127.0.0.1:9999/v1///' })
    const { gateway } = makeGateway(provider)
    const fetchMock = vi.fn(async () => okResponse('ok'))
    vi.stubGlobal('fetch', fetchMock)

    await gateway.chat({
      providerId: 'provider-1', messages: [{ role: 'user', content: 'hi' }]
    })

    const calledUrl = String((fetchMock.mock.calls as unknown[][])[0][0])
    expect(calledUrl).toBe('http://127.0.0.1:9999/v1/chat/completions')
  })

  it('Bearer Token 使用 KeyStore 返回的 Key', async () => {
    const provider = makeProvider()
    const { gateway, keyStore } = makeGateway(provider)
    ;(keyStore.read as any).mockReturnValue('decrypted-secret-key')
    let capturedAuth: string | undefined
    vi.stubGlobal('fetch', vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      capturedAuth = (init!.headers as Record<string, string>)['Authorization']
      return okResponse('ok')
    }))

    await gateway.chat({
      providerId: 'provider-1', messages: [{ role: 'user', content: 'hi' }]
    })

    expect(capturedAuth).toBe('Bearer decrypted-secret-key')
  })
})

const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMQmG36HwADfwHg2WmMcAAAAABJRU5ErkJggg=='

describe('ModelGateway.generateImage - 比例制请求', () => {
  const imageProvider = () => makeProvider({
    capabilities: { chat: true, jsonMode: true, streaming: false, vision: false, image: true }
  })

  it('把比例、质量、分辨率写进请求体，不发送像素尺寸', async () => {
    const { gateway } = makeGateway(imageProvider())
    let body: Record<string, unknown> | undefined
    vi.stubGlobal('fetch', vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      body = JSON.parse(String(init?.body)) as Record<string, unknown>
      return jsonResponse({ data: [{ b64_json: PNG_BASE64 }], model: 'gpt-image-2-vip' })
    }))

    const result = await gateway.generateImage({
      providerId: 'provider-1', model: 'gpt-image-2-vip', prompt: '中文提示词',
      ratio: '21:9', quality: 'low', resolution: '1k'
    })

    expect(body).toMatchObject({
      model: 'gpt-image-2-vip', prompt: '中文提示词', size: '21:9', quality: 'low', resolution: '1k', n: 1
    })
    expect(String(body!.size)).not.toMatch(/x/i)
    expect(result.base64).toBe(PNG_BASE64)
  })

  it('像素尺寸会换算成最简比例', async () => {
    const { gateway } = makeGateway(imageProvider())
    let body: Record<string, unknown> | undefined
    vi.stubGlobal('fetch', vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      body = JSON.parse(String(init?.body)) as Record<string, unknown>
      return jsonResponse({ data: [{ b64_json: PNG_BASE64 }] })
    }))

    await gateway.generateImage({
      providerId: 'provider-1', model: 'gpt-image-2-vip', prompt: 'p', size: '1536x864', quality: 'low'
    })

    expect(body!.size).toBe('16:9')
  })

  it('非 gpt-image 系列保留像素尺寸，且不追加 quality/resolution', async () => {
    const { gateway } = makeGateway(imageProvider())
    let body: Record<string, unknown> | undefined
    vi.stubGlobal('fetch', vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      body = JSON.parse(String(init?.body)) as Record<string, unknown>
      return jsonResponse({ data: [{ b64_json: PNG_BASE64 }] })
    }))

    await gateway.generateImage({
      providerId: 'provider-1', model: 'seedream-3.0', prompt: 'p', size: '1024x1024', quality: 'low', resolution: '1k'
    })

    expect(body!.size).toBe('1024x1024')
    expect(body).not.toHaveProperty('quality')
    expect(body).not.toHaveProperty('resolution')
  })

  it('提交失败只发一次请求，不重试（避免重复建任务）', async () => {
    const { gateway } = makeGateway(imageProvider())
    const fetchMock = vi.fn(async () => jsonResponse({ code: 'invalid_request', message: '输入参数无效' }, 400))
    vi.stubGlobal('fetch', fetchMock)

    await expect(gateway.generateImage({
      providerId: 'provider-1', model: 'gpt-image-2-vip', prompt: 'p', ratio: '1:1'
    })).rejects.toMatchObject({ kind: 'ProviderError' })

    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('供应商用顶层 message 报错时，用户能看到真实原因', async () => {
    const { gateway } = makeGateway(imageProvider())
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ code: 'invalid_request', message: '缺少必填参数: prompt' }, 400)))

    await expect(gateway.generateImage({
      providerId: 'provider-1', model: 'gpt-image-2-vip', prompt: 'p', ratio: '1:1'
    })).rejects.toThrow(/缺少必填参数/)
  })

  it.each([503, 408, 429])('像素制接口 HTTP %s 只计一次提交与一次日志', async (status) => {
    const { gateway, database } = makeGateway({ ...imageProvider(), baseUrl: 'https://api.999555999.com/v1' })
    const fetchMock = vi.fn(async () => jsonResponse({ message: '供应商暂不可用' }, status))
    vi.stubGlobal('fetch', fetchMock)
    await expect(gateway.generateImage({ providerId: 'provider-1', model: 'gpt-image-2', prompt: 'p' }))
      .rejects.toMatchObject({ status, ...(status === 429 ? {} : { imageResultPending: true, retryable: false }) })
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('/images/generations'), expect.objectContaining({ method: 'POST', redirect: 'manual' }))
    expect(database.recordModelCall).toHaveBeenCalledOnce()
  })

  it('像素制提交超时不会重发', async () => {
    const { gateway, database } = makeGateway({ ...imageProvider(), baseUrl: 'https://api.999555999.com/v1' })
    const fetchMock = vi.fn(async () => { throw new DOMException('Timed out', 'AbortError') })
    vi.stubGlobal('fetch', fetchMock)
    await expect(gateway.generateImage({ providerId: 'provider-1', model: 'gpt-image-2', prompt: 'p' }))
      .rejects.toMatchObject({ kind: 'TimeoutError', imageResultPending: true })
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(database.recordModelCall).toHaveBeenCalledOnce()
  })

  it('仅返回 task_id 也登记原任务；续查异常后只读取原任务并恢复 base64', async () => {
    const { gateway, database } = makeGateway(imageProvider())
    const taskCreated = vi.fn()
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ task_id: 'id/a' }))
      .mockResolvedValueOnce(jsonResponse({ message: 'lookup unavailable' }, 503))
      .mockResolvedValueOnce(jsonResponse({ status: 'completed', result: { data: [{ b64_json: PNG_BASE64 }] } }))
    vi.stubGlobal('fetch', fetchMock)
    const input = { providerId: 'provider-1', model: 'gpt-image-2', prompt: 'p' }
    await expect(gateway.generateImage({ ...input, onTaskCreated: taskCreated }))
      .rejects.toMatchObject({ imageResultPending: true, message: expect.stringContaining('续查原任务') })
    expect(taskCreated).toHaveBeenCalledExactlyOnceWith('id/a')
    expect(database.recordModelCall).toHaveBeenCalledWith(expect.objectContaining({ taskId: 'id/a', success: false }))
    await expect(gateway.resumeImageTask({ ...input, taskId: 'id/a' })).resolves.toMatchObject({ base64: PNG_BASE64, taskId: 'id/a' })
    expect(fetchMock.mock.calls.map(([url, options]) => [String(url), options?.method ?? 'GET'])).toEqual([
      [expect.stringMatching(/generations$/), 'POST'],
      [expect.stringMatching(/generations\/id%2Fa$/), 'GET'],
      [expect.stringMatching(/generations\/id%2Fa$/), 'GET']
    ])
  })

  it('异步任务完成时返回任务 id 与实际费用', async () => {
    const { gateway } = makeGateway(imageProvider())
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const target = String(url)
      if (target.includes('example.com')) return new Response(Uint8Array.from(Buffer.from(PNG_BASE64, 'base64')), { status: 200 })
      if (target.endsWith('/images/generations')) return jsonResponse({ id: 'tsk_1', status: 'pending' })
      return jsonResponse({
        id: 'tsk_1',
        status: 'completed',
        result: { data: [{ url: 'https://example.com/a.png' }] },
        billing: { status: 'settled', cost_usd: '0.0048' }
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    const result = await gateway.generateImage({
      providerId: 'provider-1', model: 'gpt-image-2-vip', prompt: 'p', ratio: '16:9', quality: 'low', resolution: '1k'
    })

    expect(result.taskId).toBe('tsk_1')
    expect(result.costUsd).toBeCloseTo(0.0048)
    expect(result.base64.length).toBeGreaterThan(0)
  })
})

describe('生图尺寸与错误体解析', () => {
  it('比例字符串保持原样，像素换算成最简比例', () => {
    expect(normalizeImageRatio('16:9')).toBe('16:9')
    expect(normalizeImageRatio('21:9')).toBe('21:9')
    expect(normalizeImageRatio('1024x1024')).toBe('1:1')
    expect(normalizeImageRatio('1536x864')).toBe('16:9')
    expect(normalizeImageRatio('1024x768')).toBe('4:3')
    expect(normalizeImageRatio('')).toBeUndefined()
    expect(normalizeImageRatio(undefined)).toBeUndefined()
  })

  it('兼容 {code,message} 与 {error:{message}} 两种错误体', () => {
    expect(extractErrorMessage('{"code":"invalid_request","message":"缺少必填参数: prompt"}')).toBe('缺少必填参数: prompt')
    expect(extractErrorMessage('{"error":{"message":"boom"}}')).toBe('boom')
    expect(extractErrorMessage('{"ResponseMetadata":{"Error":{"Message":"quota"}}}')).toBe('quota')
    expect(extractErrorMessage('not json')).toBeUndefined()
  })
})

describe('模型级请求参数（params）', () => {
  it('豆包 seed 系列未显式指定时默认关闭思考', () => {
    expect(resolveChatParams('doubao-seed-2-1-turbo-260628')).toEqual({ thinking: { type: 'disabled' } })
    expect(resolveChatParams('doubao-seed-2-1-turbo-260628', { temperature: 0.1 })).toEqual({
      temperature: 0.1,
      thinking: { type: 'disabled' }
    })
  })

  it('用户显式指定思考参数时不再覆盖', () => {
    expect(resolveChatParams('doubao-seed-2-1-turbo-260628', { thinking: { type: 'enabled' } }))
      .toEqual({ thinking: { type: 'enabled' } })
    expect(resolveChatParams('doubao-seed-2-1-turbo-260628', { reasoning_effort: 'minimal' }))
      .toEqual({ reasoning_effort: 'minimal' })
  })

  it('非豆包模型不追加任何参数', () => {
    expect(resolveChatParams('glm-4-flash')).toEqual({})
    expect(resolveChatParams('gpt-4o', { temperature: 0.2 })).toEqual({ temperature: 0.2 })
  })

  it('params 合并进请求体，但不能覆盖 model / messages / stream', async () => {
    const provider = makeProvider()
    provider.models[0] = {
      ...provider.models[0],
      params: { thinking: { type: 'disabled' }, model: 'evil-model', messages: [], stream: true }
    }
    const { gateway } = makeGateway(provider)
    let body: Record<string, unknown> | undefined
    vi.stubGlobal('fetch', vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      body = JSON.parse(String(init?.body)) as Record<string, unknown>
      return okResponse('ok')
    }))

    await gateway.chat({ providerId: 'provider-1', messages: [{ role: 'user', content: 'hi' }] })

    expect(body!.thinking).toEqual({ type: 'disabled' })
    expect(body!.model).toBe('moliu-test-model')
    expect(body!.messages).toEqual([{ role: 'user', content: 'hi' }])
    expect(body!.stream).toBeUndefined()
  })
})

describe('透明背景与参考图编辑', () => {
  const imageProvider = () => makeProvider({
    capabilities: { chat: true, jsonMode: true, streaming: false, vision: false, image: true }
  })

  it('比例 → 1K 像素（改图接口只吃像素尺寸）', () => {
    expect(pixelSizeForRatio('1:1')).toBe('1024x1024')
    expect(pixelSizeForRatio('16:9')).toBe('1536x864')
    expect(pixelSizeForRatio('21:9')).toBe('2016x864')
    expect(pixelSizeForRatio('7:5')).toBeUndefined()
    expect(pixelSizeForRatio(undefined)).toBeUndefined()
  })

  it('生成请求带 background=transparent', async () => {
    const { gateway } = makeGateway(imageProvider())
    let body: Record<string, unknown> | undefined
    vi.stubGlobal('fetch', vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      body = JSON.parse(String(init?.body)) as Record<string, unknown>
      return jsonResponse({ data: [{ b64_json: PNG_BASE64 }] })
    }))

    await gateway.generateImage({
      providerId: 'provider-1', model: 'gpt-image-2-vip', prompt: '贴纸',
      ratio: '1:1', quality: 'low', resolution: '1k', background: 'transparent'
    })

    expect(body!.background).toBe('transparent')
  })

  it('改图走 multipart，并用任务 id 轮询结果', async () => {
    const { gateway } = makeGateway(imageProvider())
    let formSnapshot: { model: FormDataEntryValue | null; image: FormDataEntryValue | null; size: FormDataEntryValue | null } | undefined
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const target = String(url)
      if (target.endsWith('/images/edits')) {
        expect(init?.body).toBeInstanceOf(FormData)
        const form = init!.body as FormData
        formSnapshot = { model: form.get('model'), image: form.get('image'), size: form.get('size') }
        return jsonResponse({ id: 'tsk_edit', status: 'pending' })
      }
      if (target.includes('example.com/out.png')) {
        return new Response(Uint8Array.from(Buffer.from(PNG_BASE64, 'base64')), { status: 200 })
      }
      return jsonResponse({
        id: 'tsk_edit', status: 'completed',
        result: { data: [{ url: 'https://example.com/out.png' }] }
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    const result = await gateway.editImage({
      providerId: 'provider-1', model: 'gpt-image-2-vip', prompt: '把背景换成夜景',
      imageUrl: 'https://example.com/ref.png', size: '1024x1024', quality: 'low'
    })

    expect(formSnapshot).toEqual({ model: 'gpt-image-2-vip', image: 'https://example.com/ref.png', size: '1024x1024' })
    expect(result.taskId).toBe('tsk_edit')
    expect(result.remoteUrl).toBe('https://example.com/out.png')
    expect(result.base64.length).toBeGreaterThan(0)
  })
})

describe('本地图片上传', () => {
  const imageProvider = () => makeProvider({
    capabilities: { chat: true, jsonMode: true, streaming: false, vision: false, image: true }
  })

  it('multipart 上传后返回公网 URL', async () => {
    const { gateway } = makeGateway(imageProvider())
    let uploaded: File | null = null
    vi.stubGlobal('fetch', vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const form = init!.body as FormData
      uploaded = form.get('file') as File
      return jsonResponse({ data: { id: 'upload_1', url: 'https://files.example.com/a.png' }, success: true })
    }))

    const url = await gateway.uploadImage({
      providerId: 'provider-1',
      bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
      fileName: 'a.png'
    })

    expect(url).toBe('https://files.example.com/a.png')
    expect(uploaded).toBeInstanceOf(File)
    expect(uploaded!.name).toBe('a.png')
    expect(uploaded!.type).toBe('image/png')
  })
})

describe('模型类型分流（kind: text / image）', () => {
  it('对话默认模型只回落到文本模型：生图默认不会被拿去跑对话', async () => {
    const provider = makeProvider({
      capabilities: { chat: true, jsonMode: true, streaming: false, vision: false, image: true },
      models: [
        {
          id: 'model-img', providerId: 'provider-1', modelId: 'gpt-image-2',
          displayName: '生图模型', kind: 'image', reasoningVariants: [], isDefault: true, enabled: true,
          createdAt: '', updatedAt: ''
        },
        {
          id: 'model-text', providerId: 'provider-1', modelId: 'glm-5.3',
          displayName: '文本模型', kind: 'text', reasoningVariants: [], isDefault: false, enabled: true,
          createdAt: '', updatedAt: ''
        }
      ]
    })
    const { gateway } = makeGateway(provider)
    vi.stubGlobal('fetch', vi.fn(async () => okResponse('text-ok', 'glm-5.3')))

    const result = await gateway.chat({ providerId: 'provider-1', messages: [{ role: 'user', content: 'hi' }] })

    expect(result.model).toBe('glm-5.3')
  })

  it('只有生图模型的供应商，对话请求给出明确错误而不是误用生图模型', async () => {
    const provider = makeProvider({
      capabilities: { chat: true, jsonMode: true, streaming: false, vision: false, image: true },
      defaultModel: 'gpt-image-2',
      models: [
        {
          id: 'model-img', providerId: 'provider-1', modelId: 'gpt-image-2',
          displayName: '生图模型', kind: 'image', reasoningVariants: [], isDefault: true, enabled: true,
          createdAt: '', updatedAt: ''
        }
      ]
    })
    const { gateway } = makeGateway(provider)
    vi.stubGlobal('fetch', vi.fn())

    await expect(gateway.chat({ providerId: 'provider-1', messages: [{ role: 'user', content: 'hi' }] }))
      .rejects.toMatchObject({ kind: 'ProviderConfigError', message: expect.stringContaining('默认文本模型') })
  })
})

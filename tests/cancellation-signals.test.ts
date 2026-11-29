import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppDatabase } from '../src/main/database.js'
import { ModelGateway } from '../src/main/gateway/model-gateway.js'
import { GatewayError, isCancelledError } from '../src/main/gateway/types.js'
import { FrameworkGenerator } from '../src/main/services/framework-generator.js'
import { MaterialSearchService } from '../src/main/services/material-search-service.js'
import type { KeyStore } from '../src/main/security/key-store.js'
import type { ProviderSummary } from '../src/shared/contracts.js'
import { makePromptRegistryStub } from './helpers/prompt-registry-stub.js'

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

function provider(): ProviderSummary {
  return {
    id: 'provider-1', displayName: 't', protocol: 'openai-compatible', baseUrl: 'http://127.0.0.1:9999/v1',
    defaultModel: 'm', enabled: true, isRelay: false,
    capabilities: { chat: true, jsonMode: false, streaming: false, vision: false, image: false },
    models: [{ id: 'model-1', providerId: 'provider-1', modelId: 'm', displayName: 'm', reasoningVariants: [], isDefault: true, enabled: true, createdAt: '', updatedAt: '' }],
    hasApiKey: true, verification: { configured: true, verified: false, stale: false }, createdAt: '', updatedAt: ''
  } as ProviderSummary
}

/** 永不返回、只在 init.signal 中止时拒绝的 fetch，用来验证取消信号确实传到了网络层 */
function hangingFetch() {
  return vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
  }))
}

describe('ModelGateway.chat 遵守 UnifiedRequest.signal (Req 15.1, 15.2)', () => {
  function gateway() {
    const database = { getProvider: vi.fn(() => provider()), recordModelCall: vi.fn() } as unknown as AppDatabase
    return new ModelGateway(database, { read: vi.fn(() => 'k') } as unknown as KeyStore)
  }

  it('只在请求体里带 signal（不传 options）时，取消仍能中止在途请求', async () => {
    const fetchMock = hangingFetch()
    vi.stubGlobal('fetch', fetchMock)
    const controller = new AbortController()
    const pending = gateway().chat({ providerId: 'provider-1', messages: [{ role: 'user', content: 'hi' }], signal: controller.signal })
    const settled = pending.then(() => 'ok', (error) => error)
    await flush()
    controller.abort()
    const error = await settled
    expect(isCancelledError(error)).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('取消信号已触发时不再发起新请求', async () => {
    const fetchMock = hangingFetch()
    vi.stubGlobal('fetch', fetchMock)
    const controller = new AbortController()
    controller.abort()
    await expect(gateway().chat({ providerId: 'provider-1', messages: [{ role: 'user', content: 'hi' }], signal: controller.signal }))
      .rejects.toMatchObject({ kind: 'CancelledError' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('请求与选项各带一个信号时，任一触发都会取消', async () => {
    vi.stubGlobal('fetch', hangingFetch())
    const requestController = new AbortController()
    const optionController = new AbortController()
    const settled = gateway().chat({ providerId: 'provider-1', messages: [{ role: 'user', content: 'hi' }], signal: requestController.signal }, { signal: optionController.signal })
      .then(() => 'ok', (error) => error)
    await flush()
    requestController.abort()
    expect(isCancelledError(await settled)).toBe(true)
  })
})

describe('MaterialSearchService.search 取消 (Req 15.2)', () => {
  const database = { listProviders: () => [{ id: 's', enabled: true, hasApiKey: true, accessMode: 'api', baseUrl: '', models: [{ enabled: true, kind: 'search' }] }] }
  const keyStore = { read: () => 'k' }

  it('请求在途时取消立即以 CancelledError 结束且不重试', async () => {
    const fetchMock = hangingFetch()
    vi.stubGlobal('fetch', fetchMock)
    const service = new MaterialSearchService(database as never, keyStore as never, 'https://search.example.com')
    const controller = new AbortController()
    const settled = service.search({ type: 'web', query: 'q' }, controller.signal).then(() => 'ok', (error) => error)
    await flush(); await flush()
    controller.abort()
    expect(isCancelledError(await settled)).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('已取消时不发起请求', async () => {
    const fetchMock = hangingFetch()
    vi.stubGlobal('fetch', fetchMock)
    const service = new MaterialSearchService(database as never, keyStore as never, 'https://search.example.com')
    const controller = new AbortController()
    controller.abort()
    await expect(service.search({ type: 'web', query: 'q' }, controller.signal)).rejects.toMatchObject({ kind: 'CancelledError' })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('FrameworkGenerator 预研透传取消 (Req 15.2, 15.5)', () => {
  it('预研搜索收到取消信号，取消后不再调用模型也不当作预研失败', async () => {
    const database = new AppDatabase(':memory:')
    database.saveProvider({
      id: 'p1', displayName: 't', protocol: 'openai-compatible', baseUrl: 'http://127.0.0.1:9999/v1', defaultModel: 'm', enabled: true, isRelay: false,
      capabilities: { chat: true, jsonMode: true, streaming: false, vision: false, image: false },
      models: [{ modelId: 'm', displayName: 'm', reasoningVariants: [], isDefault: true, enabled: true }]
    })
    const template = database.saveFrameworkTemplate({ name: '模板', sections: ['标题'], isDefault: true })
    const chat = vi.fn()
    const controller = new AbortController()
    const search = vi.fn(async (_input: unknown, signal?: AbortSignal) => {
      expect(signal).toBe(controller.signal)
      controller.abort()
      throw new GatewayError('CancelledError', '已取消本次搜索')
    })
    const generator = new FrameworkGenerator(database, { chat } as never, makePromptRegistryStub(), { search } as never)
    await expect(generator.generate({
      templateId: template.id, manualTopic: '选题', materialIds: [], count: 1, providerId: 'p1', model: 'm'
    } as never, undefined, controller.signal)).rejects.toMatchObject({ kind: 'CancelledError' })
    expect(search).toHaveBeenCalledTimes(1)
    expect(chat).not.toHaveBeenCalled()
    database.close()
  })
})

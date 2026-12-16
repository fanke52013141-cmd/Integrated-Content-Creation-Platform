import { describe, expect, it, vi } from 'vitest'
import { AppDatabase } from '../src/main/database.js'
import type { ModelGateway } from '../src/main/gateway/model-gateway.js'
import type { UnifiedRequest } from '../src/main/gateway/types.js'
import { ArticleGenerator, hasExperienceClaim, UNSUPPORTED_EXPERIENCE_NOTICE } from '../src/main/services/article-generator.js'
import { makePromptRegistryStub } from './helpers/prompt-registry-stub.js'

describe('写作事实边界', () => {
  it('标记未核实的实测说法，不把待验证方案或明确示例误作实测', () => {
    expect(hasExperienceClaim('我拿同一篇千字级 AI 初稿，用两种核法各跑了一遍。')).toBe(true)
    expect(hasExperienceClaim('这是单篇实测。')).toBe(true)
    expect(hasExperienceClaim('我采访了两位运营。')).toBe(true)
    expect(hasExperienceClaim('假设我跑了一遍，对比两个方法。')).toBe(false)
    expect(hasExperienceClaim('下一次可以用两种方法各跑一遍。')).toBe(false)
    expect(hasExperienceClaim('这不是实测。')).toBe(false)
  })

  it('真实写作服务调用：向模型注入事实边界，保留草稿、在生成历史标记而不是冒充核实', async () => {
    const db = new AppDatabase(':memory:')
    try {
      db.saveProvider({
        id: 'fake', displayName: '离线样例', protocol: 'openai-compatible', baseUrl: 'http://127.0.0.1:9999/v1',
        defaultModel: 'fixed', enabled: true, isRelay: false,
        capabilities: { chat: true, jsonMode: true, streaming: true, vision: false, image: false },
        models: [{ modelId: 'fixed', displayName: '离线样例', reasoningVariants: [], isDefault: true, enabled: true }]
      })
      const fake = '# 核稿方案\n\n我拿同一篇千字级 AI 初稿，用两种核法各跑了一遍。\n\n这篇稿子说明如何核查文章的来源。'
      const chatStream = vi.fn(async (request: UnifiedRequest) => ({
        content: fake, providerId: request.providerId, model: request.model, latencyMs: 5,
        finishReason: 'stop', jsonModeSimulated: false
      }))
      const service = new ArticleGenerator(db, { chatStream } as unknown as ModelGateway, makePromptRegistryStub())
      const result = await service.generate({ accountSelection: { mode: 'none' }, manualOutline: '对比两种尚未执行的核稿方式', materialIds: [], providerId: 'fake', model: 'fixed', count: 1 })
      expect(result.failed).toEqual([])
      const snapshot = db.workflow.getCreationRequest(result.requestId!)
      expect(result.articles[0]).toMatchObject({ status: 'draft', rawMarkdown: fake })
      expect(snapshot?.results[0].message).toContain(UNSUPPORTED_EXPERIENCE_NOTICE)
      const request = chatStream.mock.calls[0][0]
      expect(request.messages[0]).toMatchObject({ role: 'system' })
      expect(request.messages[0].content).toContain('账号定位、样文和大纲是风格与计划')
      expect(request.messages[1].content).toContain('未提供可用片段')
    } finally { db.close() }
  })
})

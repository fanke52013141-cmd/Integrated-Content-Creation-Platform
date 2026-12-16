import { randomUUID } from 'node:crypto'
import { WRITING_SKILLS_SETTING } from '../src/main/repositories/settings-catalog.js'
import { describe, expect, it } from 'vitest'
import { AppDatabase } from '../src/main/database.js'
import type { ModelGateway } from '../src/main/gateway/model-gateway.js'
import type { UnifiedRequest, UnifiedResponse } from '../src/main/gateway/types.js'
import { ArticleGenerator, isArticleFailureMessage } from '../src/main/services/article-generator.js'
import { contentCompletion } from '../src/main/services/content-completion.js'
import { makePromptRegistryStub } from './helpers/prompt-registry-stub.js'

describe('contentCompletion (Req 1.1-1.3)', () => {
  it('classifies finish reasons case-insensitively', () => {
    expect(contentCompletion('', 'stop')).toBe('invalid')
    expect(contentCompletion('x', 'length')).toBe('truncated')
    expect(contentCompletion('x', 'MAX_TOKENS')).toBe('truncated')
    expect(contentCompletion('x', 'content_filter')).toBe('blocked')
    expect(contentCompletion('x', 'refusal')).toBe('blocked')
    expect(contentCompletion('x', 'stop')).toBe('complete')
    expect(contentCompletion('x', 'STOP')).toBe('complete')
    expect(contentCompletion('x', 'end_turn')).toBe('complete')
    expect(contentCompletion('x', undefined)).toBe('unverified')
    expect(contentCompletion('x', 'eos')).toBe('unverified')
  })
})

function setup(finishReason: string | undefined) {
  const db = new AppDatabase(':memory:')
  db.saveProvider({ id: 'p1', displayName: '测试', protocol: 'openai-compatible', baseUrl: 'http://127.0.0.1:9999/v1', defaultModel: 'm1', enabled: true, isRelay: false, capabilities: { chat: true, jsonMode: false, streaming: true, vision: false, image: false }, models: [{ modelId: 'm1', displayName: 'm1', reasoningVariants: [], isDefault: true, enabled: true }] })
  const reply = async (request: UnifiedRequest): Promise<UnifiedResponse> => ({ content: '# 成稿标题\n\n第一段正文。', providerId: request.providerId, model: 'm1', latencyMs: 1, finishReason, extractionMatched: false, jsonModeSimulated: false })
  const gateway = { chat: reply, chatStream: reply } as unknown as ModelGateway
  return { db, generator: new ArticleGenerator(db, gateway, makePromptRegistryStub()) }
}

const input = { manualOutline: '测试主题', materialIds: [], providerId: 'p1', model: 'm1', count: 1 }

describe('ArticleGenerator completion handling', () => {
  it('keeps a model failure message as a failed candidate without creating an article', async () => {
    const { db } = setup('stop')
    try {
      const reply = async (request: UnifiedRequest): Promise<UnifiedResponse> => ({
        content: request.messages.some(message => String(message.content).includes('第 2 个独立成稿候选'))
          ? '抱歉，这一篇没有按要求输出。' : '# 有效文章\n\n这是正文。',
        providerId: request.providerId, model: 'm1', latencyMs: 1, finishReason: 'stop', extractionMatched: false, jsonModeSimulated: false
      })
      const generator = new ArticleGenerator(db, { chat: reply, chatStream: reply } as unknown as ModelGateway, makePromptRegistryStub())
      const result = await generator.generate({ ...input, count: 2 })
      expect(result.articles).toHaveLength(1)
      expect(result.failed).toHaveLength(1)
      expect(db.listArticles()).toHaveLength(1)
      expect(generator.listRequests()[0].results[1]).toMatchObject({
        status: 'failed', completion: 'invalid', content: '抱歉，这一篇没有按要求输出。'
      })
    } finally { db.close() }
  })

  it('applies saved writing skills to new requests and honors removal', async () => {
    const { db } = setup('stop')
    const systemMessages: string[] = []
    try {
      const reply = async (request: UnifiedRequest): Promise<UnifiedResponse> => {
        systemMessages.push(String(request.messages.find(message => message.role === 'system')?.content))
        return {
          content: '# 标题\n\n这是一段正文。', providerId: request.providerId, model: 'm1',
          latencyMs: 1, finishReason: 'stop', extractionMatched: false, jsonModeSimulated: false
        }
      }
      const generator = new ArticleGenerator(db, { chat: reply, chatStream: reply } as unknown as ModelGateway, makePromptRegistryStub())
      db.settings.write(WRITING_SKILLS_SETTING, [{ id: randomUUID(), name: '开篇', content: '以具体场景开篇' }])
      await generator.generate(input)
      db.settings.write(WRITING_SKILLS_SETTING, [])
      await generator.generate(input)
      expect(systemMessages[0]).toContain('以具体场景开篇')
      expect(systemMessages[1]).not.toContain('以具体场景开篇')
    } finally { db.close() }
  })

  it('does not reject normal prose or prose with a heading', () => {
    expect(isArticleFailureMessage('抱歉，我无法完成这次写作请求。')).toBe(true)
    expect(isArticleFailureMessage('Sorry, I cannot generate this article.')).toBe(true)
    expect(isArticleFailureMessage('抱歉，他没有完成约定，故事却从这里开始。')).toBe(false)
    expect(isArticleFailureMessage('# 道歉\n\n抱歉，我无法完成这次写作请求。')).toBe(false)
  })
  it('saves a draft without a finish reason and asks the user to verify it', async () => {
    const { db, generator } = setup(undefined)
    try {
      const result = await generator.generate(input)
      expect(result.articles).toHaveLength(1)
      expect(result.failed).toHaveLength(0)
      const saved = generator.listRequests()[0].results[0]
      expect(saved.status).toBe('succeeded')
      expect(saved.completion).toBe('unverified')
      expect(saved.message).toContain('未确认结束标记，请核对内容是否完整')
    } finally { db.close() }
  })

  it('does not add the verification note when the model finished normally', async () => {
    const { db, generator } = setup('stop')
    try {
      const result = await generator.generate(input)
      expect(result.articles).toHaveLength(1)
      expect(generator.listRequests()[0].results[0].message).not.toContain('未确认结束标记')
    } finally { db.close() }
  })

  it('still fails truncated output (including upper-case MAX_TOKENS)', async () => {
    for (const reason of ['length', 'MAX_TOKENS']) {
      const { db, generator } = setup(reason)
      try {
        const result = await generator.generate(input)
        expect(result.articles).toHaveLength(0)
        expect(result.failed).toHaveLength(1)
        expect(generator.listRequests()[0].results[0].completion).toBe('truncated')
      } finally { db.close() }
    }
  })

  it('still fails blocked output', async () => {
    const { db, generator } = setup('content_filter')
    try {
      const result = await generator.generate(input)
      expect(result.articles).toHaveLength(0)
      expect(generator.listRequests()[0].results[0].completion).toBe('blocked')
    } finally { db.close() }
  })
})

import { describe, expect, it } from 'vitest'
import type { ModelGateway } from '../src/main/gateway/model-gateway.js'
import { PublishCardGenerationService, parsePublishCardsJson } from '../src/main/services/publish-card-generation.js'

const cardResult = JSON.stringify({
  title: 'AI 总结可信度',
  pages: [
    { type: 'cover', title: '让 AI 标出原文出处', text: '减少总结失真' },
    { type: 'steps', title: '提问时加一句', text: '每条结论都附对应原文段落' }
  ],
  xiaohongshu: { title: '让 AI 标原文出处', body: '把这句话加进你的提示词。', topics: '#AI工具', digest: '' },
  wechatNewspic: { title: 'AI 总结实操', body: '', topics: '', digest: '给每条结论保留原文出处。' }
})

describe('PublishCardGenerationService', () => {
  it('generates through the gateway and validates the structured result', async () => {
    const requests: Array<{ messages: Array<{ content: string }> }> = []
    const gateway = {
      chat: async (request: { messages: Array<{ content: string }> }) => {
        requests.push(request)
        return { content: cardResult, providerId: 'p1', model: 'm1', latencyMs: 8 }
      }
    } as unknown as ModelGateway
    const result = await new PublishCardGenerationService(gateway).generate({
      providerId: 'p1', model: 'm1', articleTitle: 'AI 总结', markdown: '# AI 总结\n\n正文', angle: 'tutorial'
    })
    expect(result.pages[0].type).toBe('cover')
    expect(result.xiaohongshu.title).toBe('让 AI 标原文出处')
    expect(requests[0].messages[1].content).toContain('工具实操')
  })

  it('does not call the provider or silently truncate oversized source text', async () => {
    let called = false
    const gateway = { chat: () => { called = true } } as unknown as ModelGateway
    await expect(new PublishCardGenerationService(gateway).generate({
      providerId: 'p1', model: 'm1', articleTitle: '长文', markdown: '字'.repeat(20_001), angle: 'tutorial'
    })).rejects.toThrow('未向模型发送')
    expect(called).toBe(false)
  })

  it('rejects invalid first-page type and missing Xiaohongshu copy', () => {
    expect(() => parsePublishCardsJson(JSON.stringify({
      ...JSON.parse(cardResult),
      pages: [{ type: 'point', title: '不是封面', text: 'x' }, { type: 'point', title: '第二页', text: 'y' }]
    }))).toThrow('第一张卡片必须是封面')
    expect(() => parsePublishCardsJson(JSON.stringify({
      ...JSON.parse(cardResult),
      xiaohongshu: { title: '标题', body: '', topics: '', digest: '' }
    }))).toThrow('小红书发布正文为空')
  })
})

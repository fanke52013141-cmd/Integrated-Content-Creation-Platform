import { describe, expect, it } from 'vitest'
import { AppDatabase } from '../src/main/database.js'
import type { ModelGateway } from '../src/main/gateway/model-gateway.js'
import type { UnifiedRequest, UnifiedResponse } from '../src/main/gateway/types.js'
import { ArticleGenerator } from '../src/main/services/article-generator.js'
import { ReviewService } from '../src/main/services/review-service.js'
import { VisualPackGenerator } from '../src/main/services/visual-pack-generator.js'
import { createAccountFields } from '../src/shared/domain.js'
import { makePromptRegistryStub } from './helpers/prompt-registry-stub.js'

const PACK_XML = '<配图方案><封面><主视觉>主视觉</主视觉><封面文案>文案</封面文案><提示词>cover prompt</提示词></封面><文内配图><图><位置>开头</位置><用途>说明</用途><比例>16:9</比例><提示词>inline prompt</提示词><替代文本>alt</替代文本></图></文内配图><发布配图><图><位置>发布</位置><用途>分享</用途><比例>1:1</比例><提示词>release prompt</提示词><替代文本>alt</替代文本></图></发布配图></配图方案>'
const REVIEW_XML = '<评审意见>位置：开头｜严重程度：中｜问题：示例问题｜建议：示例建议\n总体建议：整体可读</评审意见>'

function fakeGateway(content: string): { gateway: ModelGateway; requests: UnifiedRequest[] } {
  const requests: UnifiedRequest[] = []
  const reply = async (request: UnifiedRequest): Promise<UnifiedResponse> => {
    requests.push(request)
    return { content, providerId: request.providerId, model: request.model ?? 'm1', latencyMs: 1, finishReason: 'stop', extractionMatched: false, jsonModeSimulated: false }
  }
  return { gateway: { chat: reply, chatStream: reply } as unknown as ModelGateway, requests }
}

function setup(limits?: { contextLimit?: number; outputLimit?: number }) {
  const db = new AppDatabase(':memory:')
  db.saveProvider({ id: 'p1', displayName: '测试', protocol: 'openai-compatible', baseUrl: 'http://127.0.0.1:9999/v1', defaultModel: 'm1', enabled: true, isRelay: false, capabilities: { chat: true, jsonMode: false, streaming: true, vision: false, image: false }, models: [{ modelId: 'm1', displayName: 'm1', reasoningVariants: [], isDefault: true, enabled: true, ...limits }] })
  // 先建的账号成为界面「当前账号」；文章归属另一个账号，用来证明注入取的是文章自身账号
  const current = db.saveAccount({ fields: createAccountFields({ 账号名称: '当前界面账号' }), wizardAnswers: [], status: 'locked', source: 'manual' })
  db.addAccountRedline({ profileId: current.id, kind: 'dont', content: '当前账号的红线不应出现' })
  const owner = db.saveAccount({ fields: createAccountFields({ 账号名称: '文章所属账号', 写作风格: '犀利克制' }), wizardAnswers: [], status: 'locked', source: 'manual' })
  db.addAccountRedline({ profileId: owner.id, kind: 'dont', content: '禁止使用营销号口吻' })
  db.saveAccountStyleSample({ profileId: owner.id, title: '代表作', tag: '全文语感', excerpt: '这段样文正文不应被注入评审与配图请求。' })
  const withAccount = db.saveArticle({ materialIds: [], manualOutline: '', status: 'draft', source: 'manual', rawMarkdown: '# 有账号的文章\n\n正文段落。', accountId: owner.id })
  const noAccount = db.saveArticle({ materialIds: [], manualOutline: '', status: 'draft', source: 'manual', rawMarkdown: '# 无账号的文章\n\n正文段落。' })
  return { db, withAccount, noAccount }
}

function userText(request: UnifiedRequest): string {
  return request.messages.filter((m) => m.role === 'user').map((m) => String(m.content)).join('\n')
}

describe('Req 18: review & visual pack inject the article owner account context', () => {
  it('review injects owner positioning and redlines, excludes style samples and the current-account context', async () => {
    const { db, withAccount } = setup()
    try {
      const { gateway, requests } = fakeGateway(REVIEW_XML)
      const service = new ReviewService(db, gateway, new ArticleGenerator(db, gateway, makePromptRegistryStub()))
      const roleId = db.listReviewRoles()[0].id
      await service.start({ articleId: withAccount.id, roleIds: [roleId], fallbackProviderId: 'p1', fallbackModel: 'm1' })
      expect(requests).toHaveLength(1)
      const text = userText(requests[0])
      expect(text).toContain('<账号定位>')
      expect(text).toContain('文章所属账号')
      expect(text).toContain('禁止使用营销号口吻')
      expect(text).not.toContain('这段样文正文不应被注入')
      expect(text).not.toContain('当前账号的红线不应出现')
    } finally { db.close() }
  })

  it('review keeps the original request when the article has no account', async () => {
    const { db, noAccount } = setup()
    try {
      const { gateway, requests } = fakeGateway(REVIEW_XML)
      const service = new ReviewService(db, gateway, new ArticleGenerator(db, gateway, makePromptRegistryStub()))
      await service.start({ articleId: noAccount.id, roleIds: [db.listReviewRoles()[0].id], fallbackProviderId: 'p1', fallbackModel: 'm1' })
      expect(requests).toHaveLength(1)
      expect(userText(requests[0])).not.toContain('<账号定位>')
      expect(userText(requests[0]).startsWith('<成稿>')).toBe(true)
    } finally { db.close() }
  })

  it('reserves enough output for reasoning and does not accept a truncated opinion', async () => {
    const { db, withAccount } = setup()
    try {
      const requests: UnifiedRequest[] = []
      const reply = async (request: UnifiedRequest): Promise<UnifiedResponse> => {
        requests.push(request)
        return { content: REVIEW_XML, providerId: request.providerId, model: 'm1', latencyMs: 1, finishReason: 'length', extractionMatched: false, jsonModeSimulated: false }
      }
      const gateway = { chat: reply, chatStream: reply } as unknown as ModelGateway
      const service = new ReviewService(db, gateway, new ArticleGenerator(db, gateway, makePromptRegistryStub()))
      const result = await service.start({ articleId: withAccount.id, roleIds: [db.listReviewRoles()[0].id], fallbackProviderId: 'p1', fallbackModel: 'm1' })
      expect(requests[0].maxTokens).toBe(12_000)
      expect(result.task.status).toBe('failed')
      expect(result.failed[0].message).toContain('输出达到模型上限')
      expect(result.task.opinions.filter(opinion => opinion.roleId)).toHaveLength(0)
    } finally { db.close() }
  })

  it('keeps review usable with smaller context windows and respects configured output limits', async () => {
    for (const limits of [{ contextLimit: 8_000 }, { contextLimit: 32_000, outputLimit: 2_048 }]) {
      const { db, noAccount } = setup(limits)
      try {
        const { gateway, requests } = fakeGateway(REVIEW_XML)
        const service = new ReviewService(db, gateway, new ArticleGenerator(db, gateway, makePromptRegistryStub()))
        const result = await service.start({ articleId: noAccount.id, roleIds: [db.listReviewRoles()[0].id], fallbackProviderId: 'p1', fallbackModel: 'm1' })
        expect(result.task.status).toBe('completed')
        expect(requests[0].maxTokens).toBeLessThanOrEqual(limits.outputLimit ?? 5_500)
        if (limits.outputLimit) expect(requests[0].maxTokens).toBe(limits.outputLimit)
      } finally { db.close() }
    }
  })

  it('visual pack injects owner positioning and redlines without style samples', async () => {
    const { db, withAccount } = setup()
    try {
      const { gateway, requests } = fakeGateway(PACK_XML)
      const generator = new VisualPackGenerator(db, gateway, makePromptRegistryStub())
      await generator.generate({ articleId: withAccount.id, providerId: 'p1', model: 'm1', inlineCount: 1 })
      expect(requests).toHaveLength(1)
      const text = userText(requests[0])
      expect(text).toContain('文章所属账号')
      expect(text).toContain('禁止使用营销号口吻')
      expect(text).not.toContain('这段样文正文不应被注入')
      expect(text).not.toContain('当前账号的红线不应出现')
    } finally { db.close() }
  })

  it('visual pack keeps the original request when the article has no account', async () => {
    const { db, noAccount } = setup()
    try {
      const { gateway, requests } = fakeGateway(PACK_XML)
      await new VisualPackGenerator(db, gateway, makePromptRegistryStub()).generate({ articleId: noAccount.id, providerId: 'p1', model: 'm1', inlineCount: 1 })
      expect(userText(requests[0])).not.toContain('<账号定位>')
      expect(userText(requests[0]).startsWith('<文章版本')).toBe(true)
    } finally { db.close() }
  })
})

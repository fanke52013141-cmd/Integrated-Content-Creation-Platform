import { describe, expect, it } from 'vitest'
import { AppDatabase } from '../src/main/database.js'
import { BUILTIN_PROMPTS, PromptRegistry } from '../src/main/gateway/prompt-registry.js'
import { PublishCardGenerationService } from '../src/main/services/publish-card-generation.js'
import { FrameworkGenerator } from '../src/main/services/framework-generator.js'
import type { ModelGateway } from '../src/main/gateway/model-gateway.js'
import type { UnifiedRequest, UnifiedResponse } from '../src/main/gateway/types.js'
import { createAccountFields, serializeAccountXml } from '../src/shared/domain.js'

describe('阶段 3 提示词全链路拆层与可打磨化回归验证', () => {
  it('所有内置提示词均拆分为业务层 + 输出协议层，且用户复制到上方自定义时不重复拼接', () => {
    const db = new AppDatabase(':memory:')
    try {
      const registry = new PromptRegistry(db)
      registry.seed()

      const requiredKeys = [
        'visual-studio.plan',
        'visual-studio.prompts',
        'visual-studio.review',
        'framework.critique',
        'article.generate',
        'article.revise',
        'publish-cards.generate'
      ]
      for (const key of requiredKeys) {
        const def = BUILTIN_PROMPTS.find((item) => item.key === key)
        expect(def, `缺少内置提示词 ${key}`).toBeDefined()
        expect(def?.protocol, `${key} 应拆分 protocol`).toBeTruthy()
        expect(def?.protocolMarker, `${key} 应配置 protocolMarker`).toBeTruthy()
        // 默认渲染应包含业务文案 + 协议标记
        const rendered = registry.render(key)
        expect(rendered).toContain(def!.protocolMarker!)
      }

      // 模拟用户把协议复制到上方自定义并微调：不应重复拼接两份 protocol
      const target = BUILTIN_PROMPTS.find((item) => item.key === 'publish-cards.generate')!
      db.updatePrompt(
        target.key,
        `自定义小红书风格：口语化、短句。\n\n${target.protocol}\n附加：每页正文不超过 100 字。`,
        '微调字数上限'
      )
      const customized = registry.render(target.key)
      expect(customized).toContain('自定义小红书风格')
      expect(customized).toContain('每页正文不超过 100 字')
      expect(customized.split(target.protocolMarker!).length).toBe(2)
    } finally {
      db.close()
    }
  })

  it('小红书 / 小绿书卡片生成消费 PromptRegistry 自定义提示词并注入账号定位与红线', async () => {
    const db = new AppDatabase(':memory:')
    try {
      const registry = new PromptRegistry(db)
      registry.seed()
      db.updatePrompt(
        'publish-cards.generate',
        '你是小红书垂类主编：每页必须给一个可复用的实操动作。',
        '强化实操风格'
      )

      const account = db.saveAccount({
        fields: createAccountFields({ 账号名称: '独立开发手记', 领域: 'AI 产品' }),
        wizardAnswers: [],
        status: 'locked',
        source: 'manual'
      })
      db.addAccountRedline({ profileId: account.id, kind: 'dont', content: '禁止使用“震惊”“一夜暴富”等标题党词汇' })
      const loadedAccount = db.getAccount(account.id)!
      const accountXml = serializeAccountXml(loadedAccount.fields, loadedAccount.redlines)

      const requests: UnifiedRequest[] = []
      const gateway = {
        chat: async (request: UnifiedRequest): Promise<UnifiedResponse> => {
          requests.push(request)
          return {
            providerId: request.providerId,
            model: request.model ?? 'm1',
            content: JSON.stringify({
              title: '实操卡片',
              pages: [
                { type: 'cover', title: '三步打磨提示词', text: '把结构与文风拆开' },
                { type: 'steps', title: '先改文风', text: '保持下方 JSON 结构不变' }
              ],
              xiaohongshu: { title: '提示词打磨三步法', body: '第一段\n\n第二段', topics: '#AI写作', digest: '' },
              wechatNewspic: { title: '提示词打磨实操', body: '', topics: '', digest: '先拆层再微调。' }
            }),
            latencyMs: 5,
            finishReason: 'stop',
            extractionMatched: false,
            jsonModeSimulated: false
          }
        }
      } as unknown as ModelGateway

      const service = new PublishCardGenerationService(gateway, registry)
      const result = await service.generate({
        providerId: 'p1',
        model: 'm1',
        articleTitle: '提示词打磨指南',
        markdown: '# 提示词打磨指南\n\n先拆业务层与格式层。',
        angle: 'tutorial',
        accountXml
      })

      expect(result.pages).toHaveLength(2)
      const systemContent = String(requests[0].messages[0].content)
      const userContent = String(requests[0].messages[1].content)
      expect(systemContent).toContain('你是小红书垂类主编')
      expect(systemContent).toContain('"wechatNewspic":{"title"')
      expect(userContent).toContain('<账号定位>')
      expect(userContent).toContain('禁止使用“震惊”“一夜暴富”等标题党词汇')
    } finally {
      db.close()
    }
  })

  it('框架多轮对抗 Skill 使用 PromptRegistry 中的 framework.critique 自定义提示词', async () => {
    const db = new AppDatabase(':memory:')
    try {
      db.saveProvider({
        id: 'p1',
        displayName: '测试',
        protocol: 'openai-compatible',
        baseUrl: 'http://127.0.0.1:9999/v1',
        defaultModel: 'm1',
        enabled: true,
        isRelay: false,
        capabilities: { chat: true, jsonMode: true, streaming: false, vision: false, image: false },
        models: [{ modelId: 'm1', displayName: 'm1', reasoningVariants: [], isDefault: true, enabled: true }]
      })
      const registry = new PromptRegistry(db)
      registry.seed()
      db.updatePrompt(
        'framework.critique',
        '你是毒舌行业编辑，专门检查案例是否过时。',
        '定制挑刺角度'
      )
      const template = db.listFrameworkTemplates()[0]!

      const systemPrompts: string[] = []
      let call = 0
      const gateway = {
        chat: async (request: UnifiedRequest): Promise<UnifiedResponse> => {
          call += 1
          systemPrompts.push(String(request.messages[0].content))
          const content = call === 2
            ? 'PASS'
            : '<框架><标题>标题</标题><开头>开头</开头><论点一>一</论点一><论点二>二</论点二><论点三>三</论点三><结尾>尾</结尾></框架>'
          return {
            providerId: request.providerId,
            model: request.model ?? 'm1',
            content,
            latencyMs: 5,
            finishReason: 'stop',
            extractionMatched: false,
            jsonModeSimulated: false
          }
        }
      } as unknown as ModelGateway

      const generator = new FrameworkGenerator(db, gateway, registry)
      await generator.generate({
        templateId: template.id,
        manualTopic: 'AI 工作流复盘',
        materialIds: [],
        providerId: 'p1',
        model: 'm1',
        count: 1,
        research: false,
        useSkill: true
      })

      expect(systemPrompts[1]).toContain('你是毒舌行业编辑，专门检查案例是否过时')
      expect(systemPrompts[1]).toContain('仅回复「PASS」')
    } finally {
      db.close()
    }
  })
})

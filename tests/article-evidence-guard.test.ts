import { describe, expect, it, vi } from 'vitest'
import { AppDatabase } from '../src/main/database.js'
import type { ModelGateway } from '../src/main/gateway/model-gateway.js'
import { PromptRegistry } from '../src/main/gateway/prompt-registry.js'
import type { UnifiedRequest } from '../src/main/gateway/types.js'
import { ArticleGenerator, hasExperienceClaim, UNSUPPORTED_EXPERIENCE_NOTICE } from '../src/main/services/article-generator.js'

const input = { manualOutline: '对比两种尚未执行的核稿方式', materialIds: [], providerId: 'fake', model: 'fixed', count: 1 }
const fake = '# 核稿方案\n\n我拿同一篇千字级 AI 初稿，用两种核法各跑了一遍。\n\n这篇稿子说明如何核查文章的来源。'
function fixture() {
  const db = new AppDatabase(':memory:')
  db.saveProvider({
    id: 'fake', displayName: '离线样例', protocol: 'openai-compatible', baseUrl: 'http://127.0.0.1:9999/v1',
    defaultModel: 'fixed', enabled: true, isRelay: false,
    capabilities: { chat: true, jsonMode: true, streaming: true, vision: false, image: false },
    models: [{ modelId: 'fixed', displayName: '离线样例', reasoningVariants: [], isDefault: true, enabled: true }]
  })
  const chatStream = vi.fn(async (request: UnifiedRequest) => ({
    content: fake, providerId: request.providerId, model: request.model, latencyMs: 5,
    finishReason: 'stop', jsonModeSimulated: false
  }))
  const prompts = new PromptRegistry(db)
  prompts.seed()
  const service = new ArticleGenerator(db, { chatStream } as unknown as ModelGateway, prompts)
  return { db, prompts, service, chatStream }
}

describe('写作事实边界（离线模拟模型）', () => {
  it('识别作者亲测、采访及走访说法', () => {
    for (const phrase of ['我拿同一篇千字级 AI 初稿，用两种核法各跑了一遍。', '这是单篇实测。', '我采访了两位运营。', '我们实地走访过两家门店。', '我测试了这个功能。'])
      expect(hasExperienceClaim(phrase), phrase).toBe(true)
  })

  it('待验证方案、明确的否定、引语和代码示例不算作者亲测', () => {
    for (const phrase of ['假设我跑了一遍，对比两个方法。', '我计划明天实测。', '我没有亲测过。', '这不是实测。', '下一次可以用两种方法各跑一遍。', '编辑说：“我跑了一遍。”', '> 我采访了两位运营。', '~~~md\n我测试了这个功能。\n~~~'])
      expect(hasExperienceClaim(phrase), phrase).toBe(false)
  })

  it('保留原始草稿和自定义提示词；只在生成记录中提醒，且不重复注入规则', async () => {
    const { db, service, chatStream } = fixture()
    try {
      db.updatePrompt('article.generate', '开篇先给结论。', '自定义文风')
      const result = await service.generate(input)
      expect(result.failed).toEqual([])
      const snapshot = db.workflow.getCreationRequest(result.requestId!)
      expect(result.articles[0]).toMatchObject({ status: 'draft', rawMarkdown: fake })
      expect(snapshot?.results[0].message).toContain(UNSUPPORTED_EXPERIENCE_NOTICE)
      const request = chatStream.mock.calls[0][0]
      expect(request.messages[0]).toMatchObject({ role: 'system' })
      expect(String(request.messages[0].content).match(/账号定位、样文和大纲是风格与计划/g)).toHaveLength(1)
      expect(request.messages[0].content).toContain('开篇先给结论。')
      expect(db.getPromptActiveContent('article.generate')).toBe('开篇先给结论。')
      expect(request.messages[1].content).toContain('未提供可用片段')
    } finally { db.close() }
  })

  it('旧请求重试时补上写作边界，但不改写历史快照', async () => {
    const { db, service, chatStream } = fixture()
    try {
      const snapshot = { input, save: { manualOutline: input.manualOutline, materialIds: [], status: 'draft', source: 'generate', rawMarkdown: '' },
        messages: [{ role: 'system', content: '旧版写作指令' }, { role: 'user', content: '核稿方案' }] }
      const id = db.workflow.createRequest('generate', snapshot, '旧版写稿', 1)
      const result = await service.retry(id)
      expect(result.failed).toEqual([])
      expect(chatStream.mock.calls[0][0].messages[0].content).toContain('事实边界')
      expect(chatStream.mock.calls[0][0].messages[0].content).toContain('旧版写作指令')
      expect(db.workflow.getRequestInput(id)).toEqual(snapshot)
      expect(db.workflow.getCreationRequest(id)?.results[0].message).toContain(UNSUPPORTED_EXPERIENCE_NOTICE)
    } finally { db.close() }
  })

  it('素材片段存在时不提示缺少素材，也不标记为已核验', async () => {
    const { db, service } = fixture()
    try {
      const material = db.addFileMaterial({ fileName: '测试记录.txt', content: '这是一个核稿计划。', formatNote: 'TXT' })
      const result = await service.generate({ ...input, materialIds: [material.id] })
      expect(result.failed).toEqual([])
      const message = db.workflow.getCreationRequest(result.requestId!)?.results[0].message
      expect(message).not.toContain(UNSUPPORTED_EXPERIENCE_NOTICE)
      expect(message).not.toContain('已核验')
    } finally { db.close() }
  })

  it('保留热点业务提示词与新版排版组件，不用榜单排名代替输入序号', () => {
    const { db, prompts } = fixture()
    try {
      db.updatePrompt('hotspot.filter', '只针对产品经理判断。', '业务设置')
      const prompt = prompts.render('hotspot.filter')
      expect(prompt).toContain('只针对产品经理判断。')
      expect(prompt).toContain('本组全部结果')
      expect(prompt).toContain('不使用榜单排名')
      expect(prompts.render('layout.plan')).toContain('hero（金句）')
    } finally { db.close() }
  })
})

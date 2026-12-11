import { describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { AppDatabase } from '../src/main/database.js'
import {
  ContentImportService,
  detectPasteFormat,
  docxToMarkdown,
  htmlToMarkdown,
  markdownTopicItems,
  parseArticleMarkdown,
  parseCsv,
  parseFrameworkMarkdown,
  parseFrameworkJson,
  parseTopicCsv,
  parseTopicJson,
  sanitizeLayoutHtml
} from '../src/main/services/content-import-service.js'

describe('content import parsers', () => {
  it('parses topic JSON into fields without dropping unknown keys', () => {
    const items = parseTopicJson(JSON.stringify({
      topics: [
        { title: '选题 A', 核心观点: '观点 A', 自定义字段: '保留' },
        { fields: { 选题主题: '选题 B', 读者价值: '价值 B' } }
      ]
    }))
    expect(items).toHaveLength(2)
    expect(items[0].fields?.['选题主题']).toBe('选题 A')
    expect(items[0].fields?.['自定义字段']).toBe('保留')
    expect(items[1].fields?.['选题主题']).toBe('选题 B')
  })

  it('parses CSV with BOM, quoted comma and header mapping', () => {
    const rows = parseCsv('\uFEFF选题主题,核心观点\r\n"选题,带逗号",观点\r\n选题 B,"多行\n观点"')
    expect(rows[0][0]).toBe('选题主题')
    const items = parseTopicCsv('\uFEFF选题主题,核心观点\n"选题,带逗号",观点\n选题 B,"多行\n观点"')
    expect(items[0].title).toBe('选题,带逗号')
    expect(items[1].fields?.['核心观点']).toContain('多行')
  })

  it('parses markdown topic lists and strips bullets/numbers', () => {
    const items = markdownTopicItems('- 选题一\n2. 选题二\n\n* 选题三')
    expect(items.map((item) => item.title)).toEqual(['选题一', '选题二', '选题三'])
  })

  it('parses framework markdown headings into sections', () => {
    const items = parseFrameworkMarkdown('# 我的框架\n\n## 开头\n第一段\n\n## 论证\n第二段')
    expect(items[0].title).toBe('我的框架')
    expect(items[0].sections?.map((section) => section.name)).toEqual(['开头', '论证'])
    expect(items[0].sections?.[1].content).toContain('第二段')
  })

  it('parses framework JSON sections and rejects empty structures', () => {
    const items = parseFrameworkJson(JSON.stringify([{ title: '框架 A', sections: [{ name: '开头', content: '内容' }] }, { title: '空框架', sections: [] }]))
    expect(items).toHaveLength(1)
    expect(items[0].sections?.[0].name).toBe('开头')
  })

  it('parses article markdown and adds a warning when no h1 exists', () => {
    const items = parseArticleMarkdown('正文没有标题')
    expect(items[0].title).toBe('未命名文章')
    expect(items[0].warnings.length).toBe(1)
  })

  it('converts HTML to markdown while removing scripts and event handlers', () => {
    const markdown = htmlToMarkdown('<h1>标题</h1><script>alert(1)</script><p onclick="x()">正文 <strong>加粗</strong></p><a href="https://example.com">链接</a>')
    expect(markdown).toContain('# 标题')
    expect(markdown).toContain('**加粗**')
    expect(markdown).toContain('[链接](https://example.com)')
    expect(markdown).not.toContain('script')
    expect(markdown).not.toContain('onclick')
  })

  it('detects obvious pasted formats', () => {
    expect(detectPasteFormat('topic', '{"topics":[]}')).toBe('json')
    expect(detectPasteFormat('topic', '标题,观点\nA,B')).toBe('csv')
    expect(detectPasteFormat('framework', '# 标题\n## 章节')).toBe('markdown')
  })
})

describe('ContentImportService commit', () => {
  function withDatabase(run: (database: AppDatabase) => Promise<void>): Promise<void> {
    const dir = mkdtempSync(join(tmpdir(), 'moliu-import-'))
    const database = new AppDatabase(join(dir, 'moliu.db'))
    return run(database).finally(() => { database.close(); rmSync(dir, { recursive: true, force: true }) })
  }

  it('assigns each imported topic to both selected accounts', async () => {
    await withDatabase(async database => {
      const service = new ContentImportService(database)
      const accountIds: string[] = []
      for (const name of ['编辑账号一', '编辑账号二']) {
        const preview = await service.preview({ kind: 'account', content: JSON.stringify({ 账号名称: name }) })
        accountIds.push((await service.commit({ token: preview.token })).created[0].id)
      }
      const preview = await service.preview({ kind: 'topic', content: '- 选题一\n- 选题二\n- 选题三' })
      const result = await service.commit({ token: preview.token, associations: { accountIds } })
      expect(result.created).toHaveLength(3)
      const topics = database.listTopics()
      for (const id of accountIds) expect(topics.filter(topic => topic.accountIds.includes(id))).toHaveLength(3)
    })
  })

  it('imports topics as drafts and records the source', async () => {
    await withDatabase(async (database) => {
      const service = new ContentImportService(database)
      const preview = await service.preview({ kind: 'topic', content: '- 导入选题 A\n- 导入选题 B' })
      expect(preview.errors).toEqual([])
      expect(preview.items).toHaveLength(2)
      const result = await service.commit({ token: preview.token })
      expect(result.created).toHaveLength(2)
      expect(result.failed).toEqual([])
      const topics = database.listTopics()
      expect(topics).toHaveLength(2)
      expect(topics[0].status).toBe('draft')
      expect(topics[0].importSource?.tool).toBe('手动粘贴')
      expect(topics[0].versions[0].source).toBe('manual')
    })
  })

  it('imports a framework and an article without requiring account/topic/framework links', async () => {
    await withDatabase(async (database) => {
      const service = new ContentImportService(database)
      const frameworkPreview = await service.preview({ kind: 'framework', content: '# 导入框架\n\n## 开头\n\n正文' })
      const frameworkResult = await service.commit({ token: frameworkPreview.token })
      expect(frameworkResult.created).toHaveLength(1)
      const frameworks = database.listFrameworks()
      expect(frameworks[0].manualTopic).toBe('导入框架')
      expect(frameworks[0].sections.map((section) => section.name)).toEqual(['开头'])
      expect(frameworks[0].importSource?.format).toBe('markdown')

      const articlePreview = await service.preview({ kind: 'article', content: '# 导入文章\n\n正文内容' })
      const articleResult = await service.commit({ token: articlePreview.token })
      expect(articleResult.created).toHaveLength(1)
      const articles = database.listArticles()
      expect(articles[0].rawMarkdown).toContain('正文内容')
      expect(articles[0].frameworkId).toBeUndefined()
      expect(articles[0].importSource?.tool).toBe('手动粘贴')
    })
  })

  it('converts a real DOCX file through mammoth', async () => {
    const buffer = readFileSync(resolve('tests/fixtures/optimization.docx'))
    const result = await docxToMarkdown(buffer)
    expect(result.markdown.length).toBeGreaterThan(0)
    expect(result.markdown).toContain('Word')
  })

  it('imports an account profile and preserves unknown fields', async () => {
    await withDatabase(async (database) => {
      const service = new ContentImportService(database)
      const preview = await service.preview({
        kind: 'account',
        format: 'json',
        content: JSON.stringify({ 账号名称: '导入账号', 领域: '科技', 自定义字段: '保留我' })
      })
      expect(preview.errors).toEqual([])
      const result = await service.commit({ token: preview.token })
      expect(result.created).toHaveLength(1)
      const account = database.listAccounts()[0]
      expect(account.name).toBe('导入账号')
      expect(account.importSource?.tool).toBe('手动粘贴')
      const detail = database.getAccount(account.id)
      expect(detail?.fields.find((field) => field.name === '自定义字段')?.value).toBe('保留我')
    })
  })

  it('imports hot items into favorites', async () => {
    await withDatabase(async (database) => {
      const service = new ContentImportService(database)
      const preview = await service.preview({ kind: 'hot-item', format: 'csv', content: '标题,链接,来源,热度\n热点 A,https://example.com/a,微博,900' })
      expect(preview.items).toHaveLength(1)
      const result = await service.commit({ token: preview.token })
      expect(result.created).toHaveLength(1)
      const favorites = database.listHotFavorites()
      expect(favorites).toHaveLength(1)
      expect(favorites[0].hotItem.title).toBe('热点 A')
    })
  })

  it('preserves search result source, summary and publication date on direct hot-item import', async () => {
    await withDatabase(async (database) => {
      const service = new ContentImportService(database)
      const preview = await service.preview({ kind: 'hot-item', format: 'json', content: JSON.stringify({ items: [{ title: 'AI 新闻', sourceUrl: 'https://example.com/news', sourceName: '原始发布方', summary: '已核验摘要', publishedAt: '2026-10-23T08:00:00+08:00' }] }) })
      const result = await service.commit({ token: preview.token })
      expect(result.failed).toEqual([])
      expect(database.listHotFavorites()[0].hotItem).toMatchObject({ url: 'https://example.com/news', sourceTitle: '原始发布方', desc: '已核验摘要', updateTime: '2026-10-23T08:00:00+08:00' })
    })
  })

  it('versions prompt model bindings, preserves them through imports and restores them', async () => {
    await withDatabase(async (database) => {
      const provider = database.saveProvider({ displayName: '文本模型', protocol: 'openai-compatible', baseUrl: 'http://127.0.0.1:1/v1', defaultModel: 'text-test', enabled: true, isRelay: false, capabilities: {chat:true,jsonMode:true,streaming:false,vision:false,image:false}, models:[{modelId:'text-test',displayName:'文本测试',enabled:true,isDefault:true,reasoningVariants:[]}] })
      database.seedPrompts([{key:'topic.generate',title:'选题',description:'测试',template:'默认'}])
      const service = new ContentImportService(database)
      const binding = {providerId:provider.id,modelId:'text-test'}
      const preview = await service.preview({kind:'prompt',format:'json',content:JSON.stringify({prompts:[{key:'topic.generate',content:'核实资讯后生成',modelBinding:binding}]})})
      expect((await service.commit({token:preview.token})).failed).toEqual([])
      expect(database.listPromptDefs()[0].modelBinding).toEqual(binding)
      database.updatePrompt('topic.generate','继承模型','')
      expect(database.getPromptModelBinding('topic.generate')).toEqual(binding)
      database.updatePrompt('topic.generate','沿用流程','',null)
      expect(database.getPromptModelBinding('topic.generate')).toBeNull()
      database.restorePrompt('topic.generate',2)
      expect(database.getPromptModelBinding('topic.generate')).toEqual(binding)
      expect(database.listPromptVersions('topic.generate').find(v=>v.version===2)?.modelBinding).toEqual(binding)
      expect(()=>database.updatePrompt('topic.generate','无效绑定','',{providerId:provider.id,modelId:'missing'})).toThrow('不存在或已停用')
    })
  })

  it('retains prompt model routing after database restart', () => {
    const dir = mkdtempSync(join(tmpdir(), 'moliu-prompt-restart-'))
    const path = join(dir, 'moliu.db')
    let database = new AppDatabase(path)
    try {
      const provider = database.saveProvider({ displayName:'绑定模型',protocol:'openai-compatible',baseUrl:'http://127.0.0.1:1/v1',defaultModel:'model-a',enabled:true,isRelay:false,capabilities:{chat:true,jsonMode:true,streaming:false,vision:false,image:false},models:[{modelId:'model-a',displayName:'A',enabled:true,isDefault:true,reasoningVariants:[]}] })
      database.seedPrompts([{key:'topic.generate',title:'选题',description:'测试',template:'初始内容'}])
      const binding = {providerId:provider.id,modelId:'model-a'}
      database.updatePrompt('topic.generate','已配置的要求','',binding)
      database.close()
      database = new AppDatabase(path)
      expect(database.listPromptDefs()[0].modelBinding).toEqual(binding)
      database.resetPrompt('topic.generate')
      expect(database.getPromptModelBinding('topic.generate')).toBeNull()
    } finally { database.close(); rmSync(dir,{recursive:true,force:true}) }
  })

  it('imports a review report as a manual opinion', async () => {
    await withDatabase(async (database) => {
      const article = database.saveArticle({ materialIds: [], manualOutline: '', status: 'draft', rawMarkdown: '# 待评审\n\n正文', source: 'manual' })
      const service = new ContentImportService(database)
      const preview = await service.preview({ kind: 'review', format: 'csv', content: '位置,严重度,问题,建议\n第二段,高,事实没有出处,补充来源' })
      const result = await service.commit({ token: preview.token, associations: { articleId: article.id } })
      expect(result.created).toHaveLength(1)
      const tasks = database.listReviewTasks(article.id)
      expect(tasks).toHaveLength(1)
      expect(tasks[0].opinions[0].roleName).toBe('外部评审')
      expect(tasks[0].opinions[0].problems[0].issue).toBe('事实没有出处')
      expect(tasks[0].status).toBe('completed')
    })
  })

  it('imports a visual plan into a manual pack', async () => {
    await withDatabase(async (database) => {
      const article = database.saveArticle({ materialIds: [], manualOutline: '', status: 'draft', rawMarkdown: '# 配图文章\n\n正文', source: 'manual' })
      const service = new ContentImportService(database)
      const preview = await service.preview({
        kind: 'visual-plan',
        content: JSON.stringify({ cover: { visual: '封面', prompt: 'calm desk', overlayText: '' }, inlineImages: [{ location: '开头', purpose: '说明', ratio: '4:3', prompt: 'notes', alt: '' }], releaseImages: [] })
      })
      const result = await service.commit({ token: preview.token, associations: { articleId: article.id } })
      expect(result.created).toHaveLength(1)
      const packs = database.listVisualPacks(article.id)
      expect(packs).toHaveLength(1)
      expect(packs[0].inlineImages).toHaveLength(1)
    })
  })

  it('rolls back a partially imported visual plan and allows retry', async () => {
    await withDatabase(async database => {
      const article = database.saveArticle({ materialIds: [], manualOutline: '', status: 'draft', rawMarkdown: '# 正文\n\n内容', source: 'manual' })
      let calls = 0
      const assets = {
        importFromData: async (input: { packId: string; kind: 'cover' | 'inline'; slot: number; prompt: string }) => {
          if (++calls === 2) throw new Error('图片保存失败')
          return database.saveVisualAsset({ ...input, fileName: 'test.png', source: 'imported' })
        },
        removeAsset: async (id: string) => database.removeVisualAsset(id)
      }
      const service = new ContentImportService(database, assets as never)
      const preview = await service.preview({ kind: 'visual-plan', content: JSON.stringify({ cover: { visual: '封面', prompt: '封面', overlayText: '' }, inlineImages: [], releaseImages: [] }) })
      const cache = (service as unknown as { previews: Map<string, { batch: { items: Array<{ visualAssets?: unknown[] }> } }> }).previews.get(preview.token)!
      cache.batch.items[0].visualAssets = [
        { kind: 'cover', slot: 0, prompt: '封面', fileName: 'a.png', data: new Uint8Array([1]) },
        { kind: 'inline', slot: 0, prompt: '插图', fileName: 'b.png', data: new Uint8Array([2]) }
      ]
      const result = await service.commit({ token: preview.token, associations: { articleId: article.id } })
      expect(result.created).toEqual([])
      expect(result.failed).toHaveLength(1)
      expect(result.retryIndexes).toEqual([0])
      expect(database.listVisualPacks(article.id)).toEqual([])
      expect(database.listVisualAssets()).toEqual([])
      const retry = await service.commit({ token: preview.token, associations: { articleId: article.id } })
      expect(retry.created).toHaveLength(1)
      expect(retry.failed).toEqual([])
    })
  })

  it('imports external pictures into the four-stage studio without guessing ambiguous positions', async () => {
    await withDatabase(async database => {
      const article = database.saveArticle({materialIds:[],manualOutline:'',status:'draft',rawMarkdown:'# AI 资讯\n\n可精确匹配的正文。',source:'manual'})
      const service = new ContentImportService(database)
      const preview = await service.preview({kind:'visual-plan',format:'json',content:JSON.stringify({cover:{visual:'封面',prompt:'cover prompt',overlayText:''},inlineImages:[{location:'可精确匹配的正文。',purpose:'正文说明',ratio:'16:9',prompt:'inline prompt',alt:'说明图'},{location:'第二段',purpose:'待定位',ratio:'4:3',prompt:'another prompt',alt:''}],releaseImages:[]})})
      const result = await service.commit({token:preview.token,associations:{articleId:article.id}})
      expect(result.failed).toEqual([])
      const plan = database.visualStudio.plans(article.id)[0]
      expect(plan.id).toBe(result.created[0].id)
      expect(plan.pictures).toHaveLength(3)
      expect(new Set(plan.pictures.map(p=>p.slot)).size).toBe(3)
      expect(plan.pictures[0]).toMatchObject({prompt:'cover prompt',promptLocked:true,promptStale:false})
      expect(plan.pictures[1].anchor).toMatchObject({block:'可精确匹配的正文。',placement:'after'})
      expect(plan.pictures[2].anchor.block).toContain('未确认外部位置')
      expect(database.listVisualPacks(article.id)[0].rawXml).toBe('<visual-studio/>')
    })
  })

  it('imports publish metadata into the article publish form', async () => {
    await withDatabase(async (database) => {
      const article = database.saveArticle({ materialIds: [], manualOutline: '', status: 'draft', rawMarkdown: '# 发布文章\n\n正文', source: 'manual' })
      const layout = database.saveArticleLayout({
        articleId: article.id,
        articleVersionId: article.currentVersionId,
        articleStatusSnapshot: 'draft',
        platform: 'wechat',
        title: '发布文章',
        html: '<p>正文</p>',
        plainText: '正文',
        themeId: 'wechat-green'
      })
      const service = new ContentImportService(database)
      const preview = await service.preview({ kind: 'publish-form', content: JSON.stringify({ author: '张三', digest: '摘要', contentSourceUrl: 'https://example.com/a' }) })
      const result = await service.commit({ token: preview.token, associations: { articleId: article.id, layoutId: layout.id } })
      expect(result.created).toHaveLength(1)
      const form = database.workflow.getForm(article.id)
      expect(form?.author).toBe('张三')
      expect(form?.digest).toBe('摘要')
      const unmapped = await service.preview({ kind: 'publish-form', content: JSON.stringify({ writer: '李四' }) })
      expect(unmapped.errors).toEqual([])
      const rejected = await service.commit({ token: unmapped.token, associations: { articleId: article.id, layoutId: layout.id } })
      expect(rejected.failed).toHaveLength(1)
      expect(database.workflow.getForm(article.id)?.author).toBe('张三')
      const mapped = await service.preview({ kind: 'publish-form', content: JSON.stringify({ writer: '李四' }) })
      const mappedResult = await service.commit({ token: mapped.token, associations: { articleId: article.id, layoutId: layout.id }, mapping: { writer: 'author' }, replacePublishFields: { author: '张三' } })
      expect(mappedResult.failed).toEqual([])
      expect(database.workflow.getForm(article.id)?.author).toBe('李四')
      expect(database.workflow.getForm(article.id)?.digest).toBe('摘要')
      const conflict = await service.preview({ kind: 'publish-form', content: JSON.stringify({ author: '外部作者', digest: '外部摘要' }) })
      await service.commit({ token: conflict.token, associations: { articleId: article.id, layoutId: layout.id }, replacePublishFields: { author: '过期的确认', digest: '摘要' } })
      expect(database.workflow.getForm(article.id)).toMatchObject({ author: '李四', digest: '外部摘要' })
    })
  })

  it('retries only two failed records after eight of ten have committed', async () => {
    await withDatabase(async database => {
      const service = new ContentImportService(database)
      const preview = await service.preview({ kind: 'article', content: JSON.stringify(
        Array.from({ length: 10 }, (_, index) => ({ title: `稿件 ${index}`, body: `正文 ${index}` }))
      ) })
      const original = database.recordArtifactImport.bind(database)
      const failure = vi.spyOn(database, 'recordArtifactImport').mockImplementation(input => {
        if (input.source?.title === '稿件 2' || input.source?.title === '稿件 7') throw new Error('模拟来源写入失败')
        return original(input)
      })
      const first = await service.commit({ token: preview.token })
      expect(first.created).toHaveLength(8)
      expect(first.retryIndexes).toEqual([2, 7])
      expect(database.listArticles()).toHaveLength(8)
      failure.mockRestore()
      const retry = await service.commit({ token: preview.token })
      expect(retry.created).toHaveLength(2)
      expect(retry.failed).toEqual([])
      expect(new Set(database.listArticles().map(article => article.rawMarkdown)).size).toBe(10)
      expect(database.listArticles()).toHaveLength(10)
    })
  })

  it.each(['article', 'layout', 'finish'] as const)('rolls back an interrupted handoff after %s write', async point => {
    await withDatabase(async database => {
      const service = new ContentImportService(database)
      const draft = { body: '', material: '{"digest":"摘要"}', layout: '<title>交付</title><p>正文</p>', articleId: '', articleVersionId: '', layoutId: '' }
      service.savePending('publish-form', draft)
      const arrange = async (instance: ContentImportService) => ({
        stage: 'publish-form' as const, draft, body: '# 交付\n\n正文',
        layoutToken: (await instance.preview({ kind: 'layout', format: 'html', content: draft.layout })).token,
        materialToken: (await instance.preview({ kind: 'publish-form', content: draft.material })).token
      })
      const input = await arrange(service)
      const saveArticle = database.saveArticle.bind(database)
      const saveLayout = database.saveArticleLayout.bind(database)
      const recordImport = database.recordArtifactImport.bind(database)
      if (point === 'article') {
        vi.spyOn(database, 'saveArticle').mockImplementationOnce(value => {
          saveArticle(value)
          throw new Error('模拟正文写入后中断')
        })
      } else if (point === 'layout') {
        vi.spyOn(database, 'saveArticleLayout').mockImplementationOnce(value => {
          saveLayout(value)
          throw new Error('模拟排版写入后中断')
        })
      } else {
        vi.spyOn(database, 'recordArtifactImport').mockImplementation(value => {
          recordImport(value)
          if (value.artifactType === 'publish-form') throw new Error('模拟交付字段写入后中断')
        })
      }
      expect(() => service.completePending(input)).toThrow('中断')
      vi.restoreAllMocks()
      expect(database.listArticles()).toHaveLength(0)
      expect(database.listArticleLayouts()).toHaveLength(0)
      const restarted = new ContentImportService(database)
      expect(restarted.getPending('publish-form')).toEqual(draft)
      const result = restarted.completePending(await arrange(restarted))
      expect(database.listArticles()).toHaveLength(1)
      expect(database.listArticleLayouts()).toHaveLength(1)
      expect(database.workflow.getForm(result.articleId)?.digest).toBe('摘要')
      expect(restarted.getPending('publish-form')).toBeNull()
    })
  })

  it.each(['json', 'csv'] as const)('rejects 501 %s articles without writing any', async (format) => {
    await withDatabase(async (database) => {
      const service = new ContentImportService(database)
      const content = format === 'json'
        ? JSON.stringify(Array.from({ length: 501 }, (_, i) => ({ title: `稿件 ${i}`, body: '正文' })))
        : ['标题,正文', ...Array.from({ length: 501 }, (_, i) => `稿件 ${i},正文`)].join('\n')
      const preview = await service.preview({ kind: 'article', format, content })
      expect(preview.items).toHaveLength(0)
      expect(preview.errors.join()).toContain('共有 501 条，单次最多导入 500 条')
      await expect(service.commit({ token: preview.token })).rejects.toThrow('501')
      expect(database.listArticles()).toHaveLength(0)
    })
  })

  it('reports the skipped article and imports only the two valid records', async () => {
    await withDatabase(async (database) => {
      const service = new ContentImportService(database)
      const preview = await service.preview({ kind: 'article', format: 'json',
        content: JSON.stringify([{ body: '# 稿一' }, { title: '空稿' }, { body: '# 稿三' }]) })
      expect(preview.warnings).toEqual(['第 2 条缺少有效正文，已跳过'])
      expect((await service.commit({ token: preview.token })).created).toHaveLength(2)
      await expect(service.commit({ token: preview.token })).rejects.toThrow('预览已过期')
      expect(database.listArticles()).toHaveLength(2)
    })
  })

  it('imports into the selected article version and rejects a stale base', async () => {
    await withDatabase(async (database) => {
      const article = database.saveArticle({ materialIds: [], manualOutline: '原始提纲', status: 'locked', rawMarkdown: '# 原稿', source: 'manual' })
      const service = new ContentImportService(database)
      const input = { kind: 'article', format: 'markdown', content: '# 修订稿\n\n正文' } as const
      const associations = { articleId: article.id, articleVersionId: article.currentVersionId }
      const first = await service.preview(input)
      const second = await service.preview(input)
      expect((await service.commit({ token: first.token, associations })).created[0].id).toBe(article.id)
      expect((await service.commit({ token: second.token, associations })).failed[0].message).toContain('文章已有新版本')
      expect(database.getArticle(article.id)).toMatchObject({ versionCount: 2, manualOutline: '原始提纲', status: 'locked' })
      expect(database.listArticles()).toHaveLength(1)
    })
  })

  it('binds imported review comments to the historical version chosen by the editor', async () => {
    await withDatabase(async (database) => {
      const original = database.saveArticle({ materialIds: [], manualOutline: '', status: 'draft', rawMarkdown: '# 初稿', source: 'manual' })
      const current = database.saveArticle({ ...original, rawMarkdown: '# 修订', source: 'manual' })
      const service = new ContentImportService(database)
      const preview = await service.preview({ kind: 'review', content: JSON.stringify({ problems: [{ issue: '补来源', position: '第三段' }] }) })
      expect((await service.commit({ token: preview.token, associations: { articleId: current.id, articleVersionId: original.currentVersionId } })).created).toHaveLength(1)
      expect(database.listReviewTasks(current.id)[0]).toMatchObject({ articleVersionId: original.currentVersionId, articleVersionNumber: 1 })
      expect(database.getArticle(current.id)?.versionCount).toBe(2)
    })
  })

  it('rejects HTML as an article import format', async () => {
    await withDatabase(async (database) => {
      const service = new ContentImportService(database)
      await expect(service.preview({ kind: 'article', format: 'html', content: '<p>外部正文</p>' }))
        .rejects.toThrow('成品 HTML 请在文章排版中使用')
    })
  })

  it('sanitizes and imports an external layout HTML', async () => {
    await withDatabase(async (database) => {
      const article = database.saveArticle({ materialIds: [], manualOutline: '', status: 'draft', rawMarkdown: '# 排版文章\n\n正文', source: 'manual' })
      const service = new ContentImportService(database)
      const preview = await service.preview({
        kind: 'layout',
        format: 'html',
        content: '<title>外部排版</title><h1>标题</h1><p onclick="alert(1)" style="color:red">正文</p><script>alert(1)</script><style>body{display:none}</style>'
      })
      expect(preview.items[0].layout?.title).toBe('外部排版')
      expect(preview.items[0].layout?.html).not.toContain('<script')
      expect(preview.items[0].layout?.html).not.toContain('onclick')
      expect(preview.items[0].layout?.html).not.toContain('<style')
      expect(preview.items[0].layout?.html).toContain('style="color:red"')
      const result = await service.commit({ token: preview.token, associations: { articleId: article.id } })
      expect(result.created).toHaveLength(1)
      const layouts = database.listArticleLayouts(article.id)
      expect(layouts[0].title).toBe('外部排版')
      expect(layouts[0].importSource?.format).toBe('html')
    })
  })

  it('removes dangerous attributes from layout HTML', () => {
    const html = sanitizeLayoutHtml('<a href="javascript:alert(1)" onmouseover="x">ok</a><iframe src="x"></iframe>')
    expect(html).not.toContain('javascript:')
    expect(html).not.toContain('onmouseover')
    expect(html).not.toContain('<iframe')
    expect(html).toContain('ok')
  })

  it('imports prompt JSON and refuses an unknown prompt key', async () => {
    await withDatabase(async (database) => {
      database.seedPrompts([{ key: 'test.prompt', title: '测试提示词', description: '测试', template: '旧内容' }])
      const def = database.listPromptDefs()[0]
      const service = new ContentImportService(database)
      const preview = await service.preview({ kind: 'prompt', content: JSON.stringify({ prompts: [{ key: def.key, content: '新的提示词内容', note: '测试导入' }] }) })
      await service.commit({ token: preview.token })
      expect(database.getPromptActiveContent(def.key)).toBe('新的提示词内容')
      const unknown = await service.preview({ kind: 'prompt', content: JSON.stringify({ prompts: [{ key: 'not.exists', content: 'x' }] }) })
      const unknownResult = await service.commit({ token: unknown.token })
      expect(unknownResult.created).toHaveLength(0)
      expect(unknownResult.failed[0]?.message).toContain('不存在')
    })
  })

  it('detects the same external source and can update it as a new version', async () => {
    await withDatabase(async (database) => {
      const service = new ContentImportService(database)
      const content = JSON.stringify({ topics: [{ title: '冲突选题' }] })
      const first = await service.preview({ kind: 'topic', content })
      const firstResult = await service.commit({ token: first.token })
      const firstId = firstResult.created[0].id
      const second = await service.preview({ kind: 'topic', content })
      expect(second.items[0].existing?.artifactId).toBe(firstId)
      const secondResult = await service.commit({ token: second.token, mode: 'new-version' })
      expect(secondResult.created[0].id).toBe(firstId)
      expect(database.getTopic(firstId)?.versionCount).toBe(2)
      expect(database.listTopics()).toHaveLength(1)
    })
  })

  it('applies a source-to-target field mapping before saving', async () => {
    await withDatabase(async (database) => {
      const service = new ContentImportService(database)
      const preview = await service.preview({ kind: 'topic', content: JSON.stringify({ topics: [{ 主题: '映射选题', 观点: '映射观点', 丢弃: '不要' }] }) })
      const result = await service.commit({
        token: preview.token,
        mapping: { 主题: '选题主题', 观点: '核心观点', 丢弃: '不导入' }
      })
      const topic = database.getTopic(result.created[0].id)
      expect(topic?.fields['选题主题']).toBe('映射选题')
      expect(topic?.fields['核心观点']).toBe('映射观点')
      expect(topic?.fields['丢弃']).toBeUndefined()
    })
  })

  it('rejects a file path that was not picked through the main-process dialog', async () => {
    await withDatabase(async (database) => {
      const service = new ContentImportService(database)
      await expect(service.preview({ kind: 'article', filePath: resolve('tests/fixtures/optimization.docx') }))
        .rejects.toThrow('请先通过「选择文件」按钮选择文件')
    })
  })

  it('rejects an expired/unknown preview token', async () => {
    await withDatabase(async (database) => {
      const service = new ContentImportService(database)
      await expect(service.commit({ token: '00000000-0000-0000-0000-000000000000' })).rejects.toThrow('预览已过期')
    })
  })
})

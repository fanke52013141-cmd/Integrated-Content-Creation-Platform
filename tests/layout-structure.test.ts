import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { load } from 'cheerio'
import { afterEach, describe, expect, it } from 'vitest'
import { AppDatabase } from '../src/main/database.js'
import { ArticleLayoutService, applyLayoutPlan, renderLayoutMarkdown } from '../src/main/services/article-layout-service.js'
import type { CreateArticleLayoutInput, LayoutPlan, LayoutStructureBlock } from '../src/shared/contracts.js'
import { createAccountFields } from '../src/shared/domain.js'
import { normalizeStyleConfig } from '../src/shared/layout-config.js'

const sample = [
  '# 资格复审：材料 & 流程', '',
  '[[toc]]', '', '请先核对岗位表。', '', '[[secnum]]', '',
  '## 报名信息', '',
  '::: tip 2027-01-08 17:00 截止',
  '第二行须携带**身份证原件**与 [复审表][ref]。', '',
  '3. 资格复核', '   - 学历证书', '   - EXAM_A_17', '',
  '> 缺件须事先联系工作人员。', ':::', '',
  '### 材料示意', '', '![**图表替代文本**](moliu-asset://assets/check_list.png "图 1：提交材料")', '',
  '---', '', '## 岗位限制', '',
  '| 岗位 | 人数 |', '| --- | ---: |', '| 管理岗\\|专业岗 | 12 |', '',
  '重复段落。', '', '重复段落。', '',
  '```text', '[[toc]]', '::: key 这里是代码', ':::', '```', '',
  '[ref]: https://example.com/a_b_c?p=1&n=2'
].join('\r\n')

const databases = new Set<AppDatabase>()
function setup(markdown = sample, withAccount = true, path = ':memory:') {
  const db = new AppDatabase(path)
  databases.add(db)
  const accountId = withAccount ? db.saveAccount({ fields: createAccountFields({ 账号名称: '考试公告' }), wizardAnswers: [], status: 'draft', source: 'manual' }).id : undefined
  const article = db.saveArticle({ accountId, materialIds: [], manualOutline: '', status: 'draft', source: 'manual', rawMarkdown: markdown })
  const input = { articleId: article.id, platform: 'wechat' as const }
  return { db, service: new ArticleLayoutService(db), accountId, article, input }
}
afterEach(() => {
  for (const db of databases) db.close()
  databases.clear()
})

function walk(blocks: LayoutStructureBlock[]): LayoutStructureBlock[] {
  return blocks.flatMap(block => [block, ...walk(block.children ?? [])])
}

describe('结构骨架 v1：正文、主题、平台互相独立', () => {
  it('多行卡片、嵌套清单、引用、跨区块链接、编号目录与代码示例原位保留', () => {
    const { db, service, article, input } = setup()
    const preview = service.previewArticle(input)
    expect(db.listArticleLayouts()).toHaveLength(0)
    const first = service.create(input)
    const next = service.create({ ...input, themeId: 'forest', styleConfig: { accentColor: '#2255cc' } })
    expect(preview.html).toBe(first.html)
    expect(preview.plainText).toBe(first.plainText)
    expect(first.html).not.toBe(next.html)
    expect(first.plainText).toBe(next.plainText)
    expect(first.title).toBe('资格复审：材料 & 流程')
    expect(first.violations).toEqual([])
    const $ = load(first.html)
    expect($('ol').attr('start')).toBe('3')
    expect($('p').filter((_, el) => $(el).text().includes('17:00 截止')).find('br')).toHaveLength(1)
    expect($('ol li ul li').length).toBe(2)
    expect($('blockquote').text()).toContain('缺件须事先联系')
    expect($('img').attr('alt')).toBe('图表替代文本')
    expect($('body').text()).toContain('图 1：提交材料')
    expect($('body').text()).toContain('管理岗|专业岗')
    expect($('body').text().match(/本文目录/g)).toHaveLength(1)
    expect($('body').text()).toContain('一、报名信息')
    expect(first.html.indexOf('本文目录')).toBeLessThan(first.html.indexOf('请先核对'))
    for (const text of ['2027-01-08 17:00 截止', '身份证原件', 'EXAM_A_17', 'https://example.com/a_b_c?p=1&n=2', '[[toc]]', '::: key 这里是代码']) {
      expect($('body').text()).toContain(text)
      expect(first.plainText).toContain(text)
    }
    expect(first.plainText).toContain('[图：图 1：提交材料]')
    expect(first.plainText).not.toMatch(/::: tip|\[\[secnum\]\]|mly-slot/)
    expect(first.plainText).toContain('3. 资格复核\n  · 学历证书')
    expect(db.getArticle(article.id)?.rawMarkdown).toBe(article.rawMarkdown)

    const snapshot = db.getArticleLayout(first.id)!.layoutConfigSnapshot!.structure!
    expect(snapshot).toEqual(next.layoutConfigSnapshot?.structure)
    expect(snapshot).toMatchObject({ version: 1, articleVersionId: article.currentVersionId })
    const blocks = walk(snapshot.blocks)
    expect(new Set(blocks.map(block => block.id)).size).toBe(blocks.length)
    expect(blocks.find(block => block.kind === 'callout')).toMatchObject({ role: 'tip', lines: [10, 19] })
    expect(blocks.find(block => block.kind === 'table')).toMatchObject({ columns: 2, rows: 1 })
    expect(blocks.find(block => block.kind === 'image')?.images).toEqual([{
      source: 'asset', assetFileName: 'check_list.png', alt: '图表替代文本', caption: '图 1：提交材料'
    }])
    expect(blocks.map(block => block.kind)).toEqual(expect.arrayContaining(['title', 'heading', 'paragraph', 'code', 'list', 'item', 'quote', 'divider', 'sectionNumbers', 'toc']))
    expect(JSON.stringify(snapshot)).not.toMatch(/身份证原件|EXAM_A_17|example\.com|tokens|<section/)
    expect(service.create({ ...input, platform: 'web' }).layoutConfigSnapshot?.structure).toBeUndefined()
  })

  it('不把内嵌图片字节、外链签名或长文案复制到索引，图片锚点随版本生效', () => {
    const data = 'data:image/png;base64,' + 'A'.repeat(12_000)
    const source = `# 公告\n\n首段。\n\n![图示](${data})\n\n![链接](https://example.com/path?signature=private)\n\n尾段。`
    const { db, service, article, input } = setup(source)
    const plan: LayoutPlan = {
      insertions: [{ assetFileName: 'map.png', anchor: 'after-paragraph', paragraph: 1, note: '', alt: '路线图' }],
      annotations: { articleVersionId: article.currentVersionId, items: [{ startLine: 2, kind: 'key' }] }
    }
    const saved = service.create({ ...input, plan })
    expect(saved.html.indexOf('首段')).toBeLessThan(saved.html.indexOf('路线图'))
    expect(saved.html.indexOf('路线图')).toBeLessThan(saved.html.indexOf('尾段'))
    const structure = saved.layoutConfigSnapshot!.structure!
    expect(JSON.stringify(structure)).not.toMatch(/base64|signature|AAAAA/)
    expect(walk(structure.blocks).flatMap(block => block.images?.map(image => image.source) ?? [])).toEqual(['asset', 'embedded', 'external'])
    db.saveArticle({ ...article, source: 'manual', rawMarkdown: source.replace('首段', '新首段') })
    expect(() => service.create({ ...input, plan })).toThrow('正文已有新版本')
    expect(service.create(input).layoutConfigSnapshot!.structure!.blocks[0].id).not.toBe(structure.blocks[0].id)
    expect(() => applyLayoutPlan(source, { insertions: [{ ...plan.insertions[0], paragraph: 90 }] })).toThrow('重新确认配图位置')
  })

  it('图片标题作为图注、识别占位符冲突、下划线与卡片内围栏不被误改', () => {
    const source = ['# 文档', '', 'mly-slot-0', '', '::: warn 第一行', '```', ':::', '[[secnum]]', '```', '确认 **EXAM_A_17** 与 EXAM\\_A\\_17。', ':::', '', '## 小节', '', '![图注](moliu-asset://assets/p.png)'].join('\n')
    const { html, plainText } = renderLayoutMarkdown(source, 'wechat')
    for (const text of [plainText, load(html)('body').text()]) {
      expect(text).toContain('mly-slot-0')
      expect(text).toContain('第一行')
      expect(text).toContain('[[secnum]]')
      expect(text).not.toContain('一、小节')
      expect(text.match(/EXAM_A_17/g)).toHaveLength(2)
      expect(text).toContain('图注')
    }
  })

  it.each(['wechat', 'web', 'xiaohongshu'] as const)('%s：纯文不双写标题或泄漏编排语法，保留正文和真实图片', platform => {
    const rendered = renderLayoutMarkdown('# 笔记标题\n\n::: key 首行\n次行\n:::\n\n![插图](moliu-asset://assets/a.png)', platform)
    const $ = load(rendered.html)
    expect($('body').text().match(/笔记标题/g)?.length ?? 0).toBe(platform === 'wechat' ? 0 : 1)
    expect($('img').attr('src')).toBe('moliu-asset://assets/a.png')
    expect(rendered.plainText).toContain('首行\n次行')
    expect(rendered.plainText).not.toMatch(/:::|mly-slot/)
  })
})

describe('不规则表格：不把 markdown-it 的截断结果当成原稿', () => {
  it.each([
    ['多列', '| 岗位 | 人数 |\n| --- | --- |\n| 综合岗 | 12 | 仅限应届，编号 A_B_C |', 'table-row-width'],
    ['缺列', '| 岗位 | 人数 |\n| --- | --- |\n| 等待公布 |', 'table-row-width'],
    ['错误分隔行', '| 岗位 | 人数 |\n| --- |\n| 管理岗 | 17 |', 'table-header'],
    ['转义 HTML', '| A | B |\n| --- | --- |\n| 文本 | 示例 | <script>别执行()</script> |', 'table-row-width']
  ])('%s：在原位置显示完整原文，预览、保存及重开均给出提醒', (_, table, rule) => {
    const source = '# 岗位表\n\n前文\n\n' + table + '\n\n后文'
    const { service, input, db } = setup(source)
    const preview = service.previewArticle(input)
    const saved = service.create(input)
    const reopened = db.getArticleLayout(saved.id)!
    expect(preview.html).toBe(reopened.html)
    expect(preview.violations?.[0]).toMatchObject({ rule, level: 'warn' })
    expect(reopened.layoutConfigSnapshot?.structure?.warnings).toEqual(preview.violations)
    expect(saved.violations).toEqual(preview.violations)
    expect(reopened.plainText).toContain(table)
    expect(reopened.html).not.toMatch(/<script|<table/)
    const body = load(reopened.html)('body').text()
    expect(body.replaceAll('\n', '')).toContain('前文' + table.replaceAll('\n', '') + '后文')
  })

  it('卡片内及引用内的错误表格也不丢列；合法宽表和转义竖线不误降级', () => {
    const table = '| 类别 | 地点 |\n| -- | -- |\n| 管理岗 | 东区 | 须值班 |'
    const result = renderLayoutMarkdown('# 临时公告\n\n::: tip\n' + table + '\n:::\n\n' + table.replace(/^/gm, '> '), 'wechat')
    expect(result.html.match(/须值班/g)).toHaveLength(2)
    expect(result.violations?.map(v => v.rule)).toEqual(['table-row-width', 'table-row-width'])
    const wide = renderLayoutMarkdown('A|B|C|D|E\n-|-|-|-|-\n1|2|3|4|5\\|6', 'wechat')
    expect(wide.html).toContain('5|6')
    expect(wide.html).toContain('<table')
    expect(wide.violations?.map(v => v.rule)).toEqual(['table-wide'])
  })
})

describe('预览、生成和历史排版稿', () => {
  it.each([true, false])('账号绑定=%s：省略配置、仅主题、仅样式、清空 CSS 均保持一致', withAccount => {
    const { db, service, input, accountId, article } = setup('# 活动\n\n正文。\n\n![图注](moliu-asset://assets/t.png)', withAccount)
    const version = accountId ? db.setAccountLayoutDefault({
      accountId, platform: 'wechat', themeId: 'forest', styleConfig: { brandHeaderText: '本账号专属', bodyFontSize: 17 }, customCss: '.mly-body p { color: #124521 }'
    }) : undefined
    const cases: Partial<CreateArticleLayoutInput>[] = [{}, { themeId: 'modern' }, { styleConfig: { bodyFontSize: 14 } }, { styleConfig: {}, customCss: '' }]
    for (const override of cases) {
      const request = { ...input, ...override }
      const preview = service.previewArticle(request)
      const saved = service.create(request)
      expect(saved.html).toBe(preview.html)
      expect(saved.plainText).toBe(preview.plainText)
      if (!override.styleConfig) {
        const editor = service.previewMarkdown({ ...input, markdown: article.rawMarkdown, themeId: override.themeId })
        expect(editor.html).toBe(saved.html)
        expect(saved.html.includes('本账号专属')).toBe(withAccount)
      }
      expect(saved.layoutVersionId).toBe(Object.keys(override).length ? undefined : version?.id)
      if (!override.themeId) expect(saved.themeId).toBe(version?.themeId ?? 'editorial')
      if (override.customCss === '') expect(saved.html).not.toContain('#124521')
    }
    const explicit = service.previewArticle({ ...input, themeId: version?.themeId ?? 'editorial', styleConfig: normalizeStyleConfig(version?.styleConfig), customCss: version?.customCss ?? '' })
    expect(explicit.html).toBe(service.create(input).html)
  })

  it('跨窗口改账号版本或正文后拒绝静默套错稿', () => {
    const { db, service, input, accountId, article } = setup('# 稿件\n\n正文')
    const fresh = { ...input, expectedArticleVersionId: article.currentVersionId, expectedLayoutVersionId: null }
    service.previewArticle(fresh)
    db.setAccountLayoutDefault({ accountId: accountId!, platform: 'wechat', themeId: 'warm-paper' })
    expect(() => service.create(fresh)).toThrow('账号版式已更新')
    db.saveArticle({ ...article, rawMarkdown: '# 稿件二\n\n新段落', source: 'manual' })
    expect(() => service.create(fresh)).toThrow('正文已有新版本')
    expect(db.listArticleLayouts()).toHaveLength(0)
  })

  it('SQLite 重开后旧 HTML 原样可读；新快照无需建表或改写文章', () => {
    const dir = mkdtempSync(join(tmpdir(), 'layout-structure-v1-'))
    try {
      const path = join(dir, 'test.db')
      const { db, service, input, article } = setup('# 历史版本\n\n正文。', false, path)
      const legacy = db.saveArticleLayout({ ...input, articleVersionId: article.currentVersionId, articleStatusSnapshot: 'draft', title: '历史版本', html: '<p>不可改写</p>', plainText: '不可改写', renderEngineVersion: 'mly-layout-v6', layoutConfigSnapshot: { themeId: 'editorial' } })
      const current = service.create(input)
      db.close()
      databases.delete(db)
      const reopened = new AppDatabase(path)
      try {
        expect(reopened.getArticleLayout(legacy.id)?.html).toBe(legacy.html)
        expect(reopened.getArticleLayout(legacy.id)?.layoutConfigSnapshot?.structure).toBeUndefined()
        expect(reopened.getArticleLayout(current.id)?.layoutConfigSnapshot?.structure).toEqual(current.layoutConfigSnapshot?.structure)
        expect(reopened.getArticle(article.id)?.rawMarkdown).toBe(article.rawMarkdown)
      } finally { reopened.close() }
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

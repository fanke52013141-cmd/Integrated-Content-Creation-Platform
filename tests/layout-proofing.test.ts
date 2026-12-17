import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { load } from 'cheerio'
import { describe, expect, it } from 'vitest'
import { AppDatabase } from '../src/main/database.js'
import { currentVersion, latestVersion } from '../src/main/db/migrations.js'
import { ArticleLayoutService, renderLayoutMarkdown } from '../src/main/services/article-layout-service.js'
import { makeLayoutPreset, readLayoutPreset } from '../src/main/services/layout-preset.js'
import { LAYOUT_THEMES } from '../src/main/services/layout-themes.js'
import { hasBlockingViolation, validateWechatLayout } from '../src/main/services/layout-validator.js'
import { WECHAT_LAYOUT_SAMPLE_MARKDOWN } from '../src/main/services/wechat-layout-samples.js'
import { createAccountFields } from '../src/shared/domain.js'
import { LAYOUT_COMPONENTS, LAYOUT_RECIPES, STANDARD_LAYOUT_SAMPLE } from '../src/shared/layout-component-registry.js'
import { LAYOUT_ENGINE, normalizeStyleConfig, sameStyleConfig, styleForReflow, styleFromPreset, themeControlDefaults } from '../src/shared/layout-config.js'
import { contrastRatio } from '../src/shared/render-measure.js'

function css(style = ''): Record<string, string> {
  return Object.fromEntries(style.split(';').filter(value => value.includes(':')).map(value => value.trim().split(/:\s*/)))
}

// 与官方样稿测试一样，CDN 占位图替成合法的本地资产；不跳过任何正文/样式校验。
const localSample = (md: string) => md.replace('https://sample.invalid/layout-preview.png', 'moliu-asset://assets/compatibility-fixture.png')
const fixtures = Object.entries(WECHAT_LAYOUT_SAMPLE_MARKDOWN)
const variants = ['tag', 'outline', 'tinted'] as const
const matrix = LAYOUT_THEMES.flatMap(({ id }) => variants.flatMap(calloutVariant =>
  fixtures.map(([sample, markdown]) => ({ id, sample, markdown, calloutVariant }))))

describe('排版校样：读取最终内联 CSS，而非模板声明', () => {
  it('矩阵覆盖全部主题、3 种卡片和 3 类兼容样稿', () => {
    expect(LAYOUT_THEMES.map(theme => theme.id)).toContain('lemon-lab')
    expect(LAYOUT_THEMES.length).toBeGreaterThanOrEqual(11)
    expect(matrix).toHaveLength(LAYOUT_THEMES.length * 9)
  })
  it('柠檬实验室：卡片靠文字区分语义，全部已实现组件及代码块仅用三种浅底和纸墨色', () => {
    const source = [localSample(STANDARD_LAYOUT_SAMPLE), '*强调* 和 ~~删改~~', '```js\nconst a = "hello" // 示例\nconsole.log(42)\n```'].join('\n\n')
    const result = renderLayoutMarkdown(source, 'wechat', 'lemon-lab', undefined, { showTitleInBody: true, brandHeaderText: '刊头', brandFooterText: '刊尾' })
    const $ = load(result.html)
    const surfaces = { 提示: '#E6F1F2', 旁注: '#F4F5F4', 注意: '#F4F5F4', 重点: '#FFF5CE', 结论: '#FFF5CE' }
    for (const [label, color] of Object.entries(surfaces)) {
      const tag = $('p').filter((_, el) => $(el).text() === label)
      expect(tag).toHaveLength(1)
      expect(css(tag.parent().attr('style')).background).toBe(color)
      expect(contrastRatio(css(tag.attr('style')).color, color)).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio('#43524E', color)).toBeGreaterThanOrEqual(4.5)
    }
    const colors = new Set($('[style]').toArray().flatMap(el => $(el).attr('style')?.match(/#[a-f0-9]{6}/gi) ?? []))
    expect([...colors].sort()).toEqual(['#34433F', '#43524E', '#E8EFDA', '#FFF5CE', '#E6F1F2', '#F4F5F4'].sort())
    expect(result.html).not.toMatch(/<style\b/i)
    expect(css($('em').first().attr('style')).background).toBeUndefined()
    expect($('article').text()).toContain('hello')
  })

  it.each(matrix)('$id · $sample · $calloutVariant', ({ id, markdown, calloutVariant }) => {
    const output = renderLayoutMarkdown(localSample(markdown), 'wechat', id, undefined, normalizeStyleConfig({ calloutVariant }), 'fixed')
    const $ = load(output.html)
    const tag = $('p').filter((_, el) => ['重点', '结论'].includes($(el).text()))
    expect(tag).toHaveLength(1)
    const style = css(tag.attr('style'))
    const surface = style.background === 'transparent' ? css(tag.parent().attr('style')).background : style.background
    expect(style.color).toMatch(/^#[\da-f]{6}$/i)
    expect(surface).toMatch(/^#[\da-f]{6}$/i)
    expect(contrastRatio(style.color, surface)).toBeGreaterThanOrEqual(4.5)
    expect(hasBlockingViolation(validateWechatLayout(output))).toBe(false)
    expect(output.structure?.blocks.length).toBeGreaterThan(0)
  })

  it.each(LAYOUT_THEMES)('$name 的编辑器继承值与实际渲染一致，表头深浅配对', ({ id }) => {
    const sample = '# 标题\n\n## 一级\n\n### 小节\n\n正文\n\n![图注](https://sample.invalid/n.png)\n\n| 列 | 数据 |\n| --- | --- |\n| A | 42 |'
    const $ = load(renderLayoutMarkdown(sample, 'wechat', id, undefined, normalizeStyleConfig()).html)
    const controls = themeControlDefaults(id)
    const read = (selector: string) => css($(selector).first().attr('style'))
    const p = read('article > p')
    expect(p.color ?? read('article').color).toBe(controls.textColor)
    expect(parseFloat(p['font-size'])).toBe(controls.bodyFontSize)
    expect(parseFloat(p['line-height'])).toBe(controls.bodyLineHeight)
    expect(parseFloat(p.margin.split(' ')[2])).toBe(controls.paragraphSpacing)
    expect(parseFloat(read('h2')['font-size'])).toBe(controls.heading2FontSize)
    expect(parseFloat(read('h3')['font-size'])).toBe(controls.heading3FontSize)
    expect(parseFloat(read('img')['border-radius'])).toBe(controls.imageRadius)
    expect($('span,figcaption').filter((_, e) => $(e).text() === '图注').toArray()
      .some(e => parseFloat(css($(e).attr('style'))['font-size']) === controls.imageCaptionFontSize)).toBe(true)
    const th = read('th')
    expect(contrastRatio(th.color, th['background-color'] ?? th.background)).toBeGreaterThanOrEqual(4.5)
  })

  it('区分显式旧默认值、按主题继承和有意覆盖的品牌色', () => {
    const md = '# 标题\n\n## 小节\n\n::: key 内容\n:::'
    const inherited = load(renderLayoutMarkdown(md, 'wechat', 'modern').html)
    expect(css(inherited('h2').attr('style')).background).toBe('#eff6ff')
    expect(sameStyleConfig({}, { heading2Variant: 'accent-bar' })).toBe(false)
    const explicit = load(renderLayoutMarkdown(md, 'wechat', 'modern', undefined, {
      heading2Variant: 'accent-bar', heading2FontSize: 20, accentColor: '#ffff00', textColor: '#444444'
    }).html)
    expect(css(explicit('h2').attr('style'))['border-left']).toContain('4px')
    const tag = css(explicit('p').first().attr('style'))
    expect(contrastRatio(tag.color, tag.background)).toBeGreaterThanOrEqual(4.5)
    expect(css(explicit('p').last().attr('style')).color).toBe('#444444')
  })
})

describe('共享组件目录：只暴露真正可用的组合', () => {
  it('13 项原生、4 项组合、5 项规划；不渲染规划占位', () => {
    expect(new Set(LAYOUT_COMPONENTS.map(item => item.id)).size).toBe(22)
    for (const [stage, count] of [['native', 13], ['composed', 4], ['planned', 5]] as const) {
      expect(LAYOUT_COMPONENTS.filter(item => item.stage === stage)).toHaveLength(count)
    }
    for (const block of LAYOUT_COMPONENTS) {
      if (block.stage === 'planned') expect(block).not.toHaveProperty('markdown')
      else expect(STANDARD_LAYOUT_SAMPLE).toContain(block.markdown)
    }
    const sample = renderLayoutMarkdown(localSample(STANDARD_LAYOUT_SAMPLE), 'wechat', 'editorial')
    expect(sample.html).toContain('本文目录')
    expect(sample.html).toContain('好的排版')
    expect(sample.html).not.toContain('<h1')
    expect(hasBlockingViolation(validateWechatLayout(sample))).toBe(false)
  })
  it.each(LAYOUT_RECIPES)('$name 在公众号、网页、小红书和纯文中保留信息', ({ markdown, id }) => {
    const markers = {
      steps: ['写下容易误判的条件', '下次先验证这个条件'],
      timeline: ['周一', '整理易错题', '周日', '独立重做'],
      checklist: ['☑ 已核对原始数据', '☐ 待确认落款'],
      compare: ['抄写答案', '回顾错误', '重复原解法', '一周后独立复测']
    }[id]
    for (const platform of ['wechat', 'web', 'xiaohongshu'] as const) {
      const o = renderLayoutMarkdown('# 组合样稿\n\n' + markdown, platform, 'modern')
      const text = load(o.html).text()
      for (const marker of markers) {
        expect(text, platform).toContain(marker)
        expect(o.plainText, platform).toContain(marker)
      }
    }
  })
})

describe('新旧版式包', () => {
  const customCss = '/* 合法覆盖 */ .mly-body p { color: #155245; line-height: 1.8; margin: 0 0 16px; } .mly-body h2 { color: rgb(16, 55, 44) }'
  const input = { themeId: 'modern', styleConfig: { brandHeaderText: '旧版开篇' }, customCss }
  it('可移植 CSS 原样往返，旧包按原平台补足缺省，新包继承主题', () => {
    const v2 = makeLayoutPreset(input)
    expect(v2.schemaVersion).toBe(2)
    expect(readLayoutPreset(JSON.parse(JSON.stringify(v2)))).toEqual(v2)
    expect(styleFromPreset(v2, 'wechat')).toEqual(input.styleConfig)
    const v1 = readLayoutPreset({ ...v2, schemaVersion: 1 })
    expect(v1.customCss).toBe(customCss)
    expect(styleFromPreset(v1, 'wechat')).toMatchObject({ brandHeaderText: '旧版开篇', heading2Variant: 'accent-bar', bodyLineHeight: 1.8 })
    expect(styleFromPreset(v1, 'web')).toEqual({ brandHeaderText: '旧版开篇', heading2Variant: 'accent-bar', quoteVariant: 'bar' })
    expect(makeLayoutPreset({ ...input, styleConfig: { imageCaptionFontSize: 12.5 } }).styleConfig.imageCaptionFontSize).toBe(12.5)
    expect(() => readLayoutPreset({ ...v1, styleConfig: { imageCaptionFontSize: 12.5 } })).toThrow()
    expect(() => readLayoutPreset({ ...v1, schemaVersion: 3 })).toThrow()
    expect(() => makeLayoutPreset({ ...input, themeId: 'custom' })).toThrow()
    expect(() => readLayoutPreset({ ...v2, unexpected: true })).toThrow()
  })

  it.each([
    'p{color:#123 !important}', 'p{display:none}', 'p{position:fixed}', 'p{color:transparent}',
    '.mly-body p {font-size:0}', 'article{padding:999999px}', 'p{margin:-10000px}', 'p{white-space:pre}',
    'p{background:url(https://example.invalid/bg)}', '@import "external";', 'p{color:red}</style>',
    '.mly-body{p{color:#123}}', 'p{color:#123; broken', 'p{line-height:0}', 'p{line-height:12px}', 'p{text-align:start}', 'p{color:var(--a)}'
  ])('不支持的 CSS 不可导入或导出，也不能只丢掉其中一部分：%s', css => {
    const pack = makeLayoutPreset(input)
    expect(() => readLayoutPreset({ ...pack, customCss: customCss + css })).toThrow(/版式包 CSS/)
    expect(() => makeLayoutPreset({ ...input, customCss: css })).toThrow(/版式包 CSS/)
  })
})

describe('v7 旧稿和旧版式迁移', () => {
  it('保留历史 JSON/HTML；旧草稿、版本和模板按旧版读取；后续新写入才继承当前主题', () => {
    const dir = mkdtempSync(join(tmpdir(), 'layout-inheritance-'))
    const file = join(dir, 'moliu.db')
    let db = new AppDatabase(file)
    try {
      const accountId = db.saveAccount({ fields: createAccountFields({ 账号名称: '旧版账号' }), wizardAnswers: [], status: 'draft', source: 'manual' }).id
      const styleConfig = { bodyFontSize: 18, brandFooterText: '原落款' }
      const original = { accountId, themeId: 'modern', styleConfig }
      const version = db.setAccountLayoutDefault({ ...original, platform: 'wechat' })
      db.setAccountLayoutDefault({ ...original, platform: 'web' })
      const draft = db.saveAccountLayoutDraft({ ...original, platform: 'wechat', baseVersionId: version.id, expectedRevision: 0 })
      const template = db.accountLayoutTemplates.save({ ...original, name: '已保存模板' })
      const article = db.saveArticle({ accountId, materialIds: [], manualOutline: '', status: 'draft', source: 'manual', rawMarkdown: '# 测试\n\n## 小节\n\n正文' })
      const previous = db.saveArticleLayout({ articleId: article.id, platform: 'wechat', articleVersionId: article.currentVersionId, articleStatusSnapshot: 'draft',
        title: '历史稿', html: '<p>历史稿原文</p>', plainText: '历史稿原文', renderEngineVersion: 'mly-layout-v7', layoutConfigSnapshot: { themeId: 'modern', styleConfig } })
      const tables = ['account_layout_versions', 'account_layout_drafts', 'account_layout_templates']
      for (const table of tables) db['db'].exec('ALTER TABLE ' + table + ' DROP COLUMN style_engine')
      db['db'].exec('DELETE FROM schema_migrations WHERE version >= 10')
      db.close()
      db = new AppDatabase(file)
      expect(currentVersion(db['db'])).toBe(latestVersion())
      expect(readdirSync(dir).some(path => path.includes('.pre-v10'))).toBe(true)
      for (const table of tables) {
        const rows = db['db'].prepare('SELECT style_engine,style_config_json FROM ' + table).all()
        expect(rows.length).toBeGreaterThan(0)
        for (const row of rows) expect(row).toMatchObject({ style_engine: 'mly-layout-v7', style_config_json: JSON.stringify(styleConfig) })
      }
      const oldStyle = styleForReflow(styleConfig, 'mly-layout-v7', 'wechat')
      expect(oldStyle).toMatchObject({ bodyFontSize: 18, bodyLineHeight: 1.8, heading2Variant: 'accent-bar', quoteVariant: 'bar' })
      expect(db.getArticleLayout(previous.id)).toEqual(previous)
      expect(db.getAccountLayoutDefault(accountId, 'wechat')?.styleConfig).toEqual(oldStyle)
      expect(db.getAccountLayoutDefault(accountId, 'web')?.styleConfig).toEqual({ ...styleConfig, heading2Variant: 'accent-bar', quoteVariant: 'bar' })
      expect(db.getAccountLayoutDraft(accountId, 'wechat')?.styleConfig).toEqual(oldStyle)
      expect(db.accountLayoutTemplates.list(accountId)[0].styleConfig).toEqual(oldStyle)
      const service = new ArticleLayoutService(db)
      const layout = service.create({ articleId: article.id, platform: 'wechat' })
      expect(layout.renderEngineVersion).toBe(LAYOUT_ENGINE)
      expect(layout.layoutConfigSnapshot?.styleConfig).toEqual(oldStyle)
      expect(css(load(layout.html)('h2').attr('style'))['border-left']).toContain('4px')
      db.saveAccountLayoutDraft({ ...original, platform: 'wechat', styleConfig: {}, expectedRevision: draft.revision, baseVersionId: version.id })
      db.accountLayoutTemplates.save({ ...original, styleConfig: {}, name: template.name, id: template.id, expectedRevision: template.revision })
      db.setAccountLayoutDefault({ ...original, platform: 'wechat', styleConfig: {}, expectedVersionId: version.id })
      db.close()
      db = new AppDatabase(file)
      expect(db.getAccountLayoutDefault(accountId, 'wechat')?.styleConfig).toEqual({})
      expect(db.getAccountLayoutDraft(accountId, 'wechat')?.styleConfig).toEqual({})
      expect(db.accountLayoutTemplates.list(accountId)[0].styleConfig).toEqual({})
      expect(db.listAccountLayoutVersions(accountId, 'wechat')[1].styleConfig).toEqual(oldStyle)
      expect(db.getArticleLayout(previous.id)?.html).toBe(previous.html)
      const next = new ArticleLayoutService(db).create({ articleId: article.id, platform: 'wechat' })
      expect(css(load(next.html)('h2').attr('style')).background).toBe('#eff6ff')
    } finally {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

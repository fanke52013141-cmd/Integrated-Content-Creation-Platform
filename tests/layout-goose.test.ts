import { load } from 'cheerio'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppDatabase } from '../src/main/database.js'
import { ArticleLayoutService, renderLayoutMarkdown } from '../src/main/services/article-layout-service.js'
import { gooseIconBytes, gooseIconName, isGooseIcon } from '../src/main/services/layout-goose-icons.js'
import { validateWechatLayout } from '../src/main/services/layout-validator.js'
import { WechatPublishService, imageDimensionsFromBuffer } from '../src/main/services/wechat-publish-service.js'
import { listLayoutThemes } from '../src/main/services/layout-themes.js'
import { STANDARD_LAYOUT_SAMPLE } from '../src/shared/layout-component-registry.js'
import type { KeyStore } from '../src/main/security/key-store.js'
import type { VisualAssetService } from '../src/main/services/visual-asset-service.js'

const themeId = 'goose-paper'
const fit = (source: string) => renderLayoutMarkdown(source, 'wechat', themeId, undefined, { showTitleInBody: true }, 'test-v1')
const title = '# 小陈与小程\n\n'
const key = '::: key\n**先记住这一句**\n\n能翻到的记录，未必在模型手边。\n:::'
const timeline = '### 昨天\n\n> 21:12 改了主角名。\n\n### 今天\n\n> 09:10 第一句却写错了。'
const article = title + [key, timeline, key].join('\n\n')
const databases: AppDatabase[] = []

afterEach(() => {
  vi.unstubAllGlobals()
  for (const db of databases.splice(0)) db.close()
})

function channel(rawMarkdown: string) {
  const db = new AppDatabase(':memory:')
  databases.push(db)
  const item = db.saveArticle({ rawMarkdown, source: 'manual', status: 'draft', materialIds: [], manualOutline: '' })
  const layout = new ArticleLayoutService(db).create({ articleId: item.id, platform: 'wechat', themeId })
  const readAssetFile = vi.fn(async () => { throw new Error('内置图标不应读取本机文件') })
  const publisher = new WechatPublishService(db,
    { readWechatPublishSecret: () => 'fake-key' } as unknown as KeyStore,
    { readAssetFile } as unknown as VisualAssetService, 'https://wechat.test')
  return { db, item, layout, publisher, readAssetFile, input: { articleId: item.id, layoutId: layout.id, thumbMediaId: 'fake-cover' } }
}

describe('鹅黄透印：独立的手机排版模板', () => {
  it('清单标识以单色字形渲染，不改正文、嵌套内容和原始稿', () => {
    const source = title + '- ☑\uFE0E 已完成\n- ☐ 未完成\n  - **核对**原文 ☑\n\n普通文本 ☑'
    const result = fit(source)
    const $ = load(result.html)
    expect($('li').first().text()).toContain('✓ 已完成')
    expect($('li').eq(1).text()).toContain('□ 未完成')
    expect($('li').eq(2).find('strong').text()).toBe('核对')
    expect($('body').text()).toContain('原文 ☑')
    expect($('body').text()).toContain('普通文本 ☑')
    expect(validateWechatLayout(result)).toEqual([])
  })

  it('保留三个独立入口，标准稿五种卡片共用三种外观；无需额外标题行、定位或外部样式', () => {
    expect(listLayoutThemes().map(t => t.name)).toEqual(expect.arrayContaining(['AI 科普', '柠檬实验室', '鹅黄透印']))
    const result = fit(STANDARD_LAYOUT_SAMPLE.replace('https://sample.invalid/layout-preview.png', 'moliu-asset://assets/photo.png'))
    expect(validateWechatLayout(result)).toEqual([])
    expect(result.html).not.toMatch(/<style|position:|display:\s*grid|float:|data:image|class=|<script/)
    const $ = load(result.html)
    const expected = { tip: '#F5F2EB', note: '#F5F2EB', ok: '#F5F2EB', warn: '#FFFEFB', key: '#FFF0B3' }
    for (const [role, surface] of Object.entries(expected)) {
      const icon = $('img[src$="mly-goose-v1-' + role + '.png"]')
      expect(icon).toHaveLength(1)
      expect(icon.attr('style')).toContain('max-width:' + (role === 'key' ? 24 : 20) + 'px')
      const header = icon.closest('p')
      expect(header.text()).not.toBe('')
      expect(header.attr('style')).toContain('display: table;')
      expect(header.children('span')).toHaveLength(2)
      expect(header.parent().attr('style')).toContain(surface)
      expect(header.next().attr('style')).not.toContain('padding-right')
    }
  })
  it('长标题只出现一次，纯正文不丢；按日分组，普通标题无日期图标，目录只列章节', () => {
    const long = '先记住这一句：即使换了新对话，旧记录也不一定会丢'
    const body = ['[[toc]]', '## 先解释', key.replace('先记住这一句', long), timeline, '## 再动手', '### 今天', '普通文字'].join('\n\n')
    const result = fit(title + body)
    const $ = load(result.html)
    expect($('article').text().split(long)).toHaveLength(2)
    expect(result.plainText).toContain(long)
    expect($('img[src$="key.png"]').closest('p').text()).toBe(long)
    expect($('h3 img')).toHaveLength(2)
    expect($('h3 img').first().attr('src')).toContain('yesterday')
    expect($('h3 img').last().attr('src')).toContain('today')
    expect($('article > section').first().text()).toBe('本文目录先解释再动手')
    const mixed = fit(title + '::: key\n**重点**：这一句是正文。\n\n下一段\n:::')
    expect(load(mixed.html)('article').text()).toContain('重点：这一句是正文。')
  })
  it('裸图与细框保留图注和结构索引；样式词不冒充图注，不影响旧模板', () => {
    const md = title + '![原图](moliu-asset://assets/a.png)\n\n![对照图](moliu-asset://assets/b.png "细框")\n\n![替代](moliu-asset://assets/c.png "普通图注")'
    const result = fit(md)
    const $ = load(result.html)
    expect($('img').eq(0).attr('style')).not.toContain('border:')
    expect($('img').eq(1).attr('style')).toContain('border: 1px solid')
    expect($('img').eq(1).next().text()).toBe('对照图')
    expect($('img').eq(2).next().text()).toBe('普通图注')
    expect(result.plainText).not.toContain('细框')
    expect(JSON.stringify(result.structure)).not.toContain('细框')
    expect(renderLayoutMarkdown(md, 'wechat', 'lemon-lab').plainText).toContain('细框')
  })
  it('窄表只增强 0-100% 的末列，原数字不变；代码按原文展示', () => {
    const source = title + '| 实验 | 占比 |\n| --- | ---: |\n| 8/10 | 80% |\n| 3/10 | 30% |\n| 非比例 | 130% |\n\n~~~text\n::: key\n不可执行的示例\n:::\n~~~'
    const result = fit(source)
    const $ = load(result.html)
    expect($('td span[style*="height: 8px"]')).toHaveLength(2)
    expect($('td').eq(1).text()).toBe('80%')
    expect($('td').eq(5).text()).toBe('130%')
    expect($('img')).toHaveLength(0)
    expect($('article').text()).toContain('::: key')
  })
})

describe('鹅黄透印：内置图标与微信交付（本地模拟，不联网）', () => {
  it('只允许七个精确的版本化名称，像素为 96×96', () => {
    for (const role of ['tip', 'key', 'warn', 'note', 'ok', 'today', 'yesterday'] as const) {
      expect(imageDimensionsFromBuffer(gooseIconBytes(gooseIconName(role))!)).toEqual({ width: 96, height: 96 })
    }
    for (const untrusted of ['mly-goose-v1-no.png', '../mly-goose-v1-key.png', 'constructor', '__proto__']) {
      expect(isGooseIcon(untrusted)).toBe(false)
      expect(gooseIconBytes(untrusted)).toBeUndefined()
    }
  })
  it('无需绑定公众号即可复制只有装饰图的文章；手动插图路径移除装饰且不产生假占位', async () => {
    const { layout, publisher, readAssetFile } = channel(article)
    const request = vi.fn()
    vi.stubGlobal('fetch', request)
    const copied = await publisher.prepareClipboard(layout.id, 'wechat')
    expect(copied.html.match(/data:image\/png;base64/g)).toHaveLength(4)
    expect(copied.html).not.toContain('moliu-asset:')
    const manual = await publisher.prepareClipboard(layout.id, 'placeholders')
    expect(manual.imageCount).toBe(0)
    expect(manual.html).not.toMatch(/moliu-asset:|【图片|<img/)
    expect(manual.text).toContain('先记住这一句')
    expect(readAssetFile).not.toHaveBeenCalled()
    expect(request).not.toHaveBeenCalled()
  })
  it('微信草稿通道替换图床地址，重复灯泡只上传一次，内部点缀不混入用户配图库', async () => {
    const { db, publisher, input, readAssetFile } = channel(article)
    db.saveWechatPublishChannel({ appId: 'test', enabled: true }, Buffer.from('test'))
    const uploads: string[] = []
    let pushed = ''
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      if (url.includes('/token?')) return Response.json({ access_token: 'test-token', expires_in: 7200 })
      if (url.includes('/media/uploadimg?')) {
        const media = (init.body as FormData).get('media') as File
        uploads.push(media.name)
        expect(media.type).toBe('image/png')
        return Response.json({ url: 'https://mmbiz.qpic.cn/' + uploads.length })
      }
      if (url.includes('/draft/add?')) {
        pushed = JSON.parse(String(init.body)).articles[0].content
        return Response.json({ media_id: 'test-draft' })
      }
      throw new Error('非预期 API')
    }))
    expect((await publisher.preflight(input)).issues).toEqual([])
    expect((await publisher.pushDraft(input)).status).toBe('draft')
    expect(uploads).toHaveLength(3)
    expect(pushed.match(/https:\/\/mmbiz\.qpic\.cn/g)).toHaveLength(4)
    expect(pushed).not.toMatch(/data:image|moliu-asset:/)
    expect(db.listVisualAssets()).toHaveLength(0)
    expect(readAssetFile).not.toHaveBeenCalled()
  })
  it('相似前缀不能放行未登记的正文图；手动插图只计算这张真实配图', async () => {
    const { publisher, layout, input } = channel(article + '\n\n![正文图](moliu-asset://assets/mly-goose-v1-other.png)')
    const check = await publisher.preflight(input)
    expect(check.issues.join('')).toContain('未登记')
    expect((await publisher.prepareClipboard(layout.id, 'placeholders')).imageCount).toBe(1)
  })
})

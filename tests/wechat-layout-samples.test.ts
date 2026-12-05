import { describe, expect, it } from 'vitest'
import { WECHAT_LAYOUT_SAMPLE_OPTIONS } from '../src/shared/wechat-layout-samples.js'
import { AppDatabase } from '../src/main/database.js'
import { ArticleLayoutService, renderLayoutMarkdown } from '../src/main/services/article-layout-service.js'
import { validateWechatLayout } from '../src/main/services/layout-validator.js'
import { WECHAT_LAYOUT_SAMPLE_IMAGES, WECHAT_LAYOUT_SAMPLE_MARKDOWN } from '../src/main/services/wechat-layout-samples.js'

describe('公众号三类兼容样稿', () => {
  it.each(WECHAT_LAYOUT_SAMPLE_OPTIONS)('$label 保留正文并产出可检查的内联样式', ({ value }) => {
    const markdown = WECHAT_LAYOUT_SAMPLE_MARKDOWN[value].replace(
      'https://sample.invalid/layout-preview.png',
      'moliu-asset://assets/compatibility-fixture.png'
    )
    const { title, html, plainText } = renderLayoutMarkdown(markdown, 'wechat', 'editorial')
    const errors = validateWechatLayout({ title, html }).filter(item => item.level === 'error')
    expect(errors.map(item => item.rule)).toEqual([])
    expect(title).toBe(markdown.split('\n')[0].slice(2))
    expect(html).toContain('style="')
    expect(html).not.toMatch(/<(style|script)\b|\sclass=/i)

    if (value === 'short-explainer') {
      expect(plainText).toContain('旅行攻略')
      expect(plainText).toContain('引用示例')
    } else if (value === 'step-tutorial') {
      expect(html).toContain('console')
      expect(html).toContain('moliu-asset://assets/compatibility-fixture.png')
      expect(plainText).toContain('复核')
    } else {
      expect(html.match(/<t[dh]\b/g)).toHaveLength(24)
      expect(plainText).toContain('累计 36 条')
      expect(html).toContain('https://example.com/reading-review')
    }
  })

  it.each(['step-tutorial', 'charts-analysis'] as const)('%s 自带本地 PNG 预览资产', (id) => {
    const uri = WECHAT_LAYOUT_SAMPLE_IMAGES[id]!
    expect(uri).toMatch(/^data:image\/png;base64,/)
    const png = Buffer.from(uri.split(',')[1], 'base64')
    expect(png.subarray(12, 16).toString()).toBe('IHDR')
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([320, 84])
  })

  it('通过预览业务入口选择样稿并内嵌对应图片，不保留远程占位地址', () => {
    const database = new AppDatabase(':memory:')
    try {
      const service = new ArticleLayoutService(database)
      for (const { value } of WECHAT_LAYOUT_SAMPLE_OPTIONS) {
        const output = service.previewSample({ platform: 'wechat', sampleId: value })
        expect(output.title).toBe(WECHAT_LAYOUT_SAMPLE_MARKDOWN[value].split('\n')[0].slice(2))
        expect(output.html).not.toContain('sample.invalid')
        const image = WECHAT_LAYOUT_SAMPLE_IMAGES[value]
        if (image) expect(output.html).toContain(image)
      }
    } finally {
      database.close()
    }
  })
})

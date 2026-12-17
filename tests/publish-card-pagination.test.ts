import { describe, expect, it } from 'vitest'
import { paginatePublishArticle } from '../src/main/services/publish-card-pagination.js'

describe('原文分页', () => {
  it('使用原文章标题、保留正文顺序和符号，不输出配图链接', () => {
    const result = paginatePublishArticle('# 测试文章\n\n## 第一节\n\n**重点**，链接见[说明](https://example.com)。\n\n![步骤图](https://example.com/x.png)\n\n```txt\n  有缩进\n```\n\n最后一句。')
    expect(result.pages[0]).toEqual({ type: 'cover', title: '测试文章', text: '' })
    const body = result.pages.slice(1).map(page => page.text).join('\n')
    expect(body).toContain('第一节')
    expect(body).toContain('重点，链接见说明')
    expect(body).toContain('［图片：步骤图］')
    expect(body).not.toContain('https://')
    expect(body.endsWith('最后一句。')).toBe(true)
  })

  it('长行分页但不漏掉末尾文字，拒绝超容量而不是截断', () => {
    const source = '这是用来测试分页的一段汉字。'.repeat(120) + '最后不会丢失。'
    const result = paginatePublishArticle('# 分页\n\n' + source)
    expect(result.pages.length).toBeGreaterThan(2)
    expect(result.pages.slice(1).flatMap(page => page.text.split('\n')).join('')).toBe(source)
    expect(() => paginatePublishArticle('# 长文\n\n' + source.repeat(8))).toThrow('未截断正文')
    expect(() => paginatePublishArticle('# 只有标题')).toThrow('没有可分页的正文')
  })
})

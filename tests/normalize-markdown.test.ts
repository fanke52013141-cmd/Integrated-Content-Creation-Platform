import { describe, expect, it } from 'vitest'
import { normalizeMarkdown } from '../src/main/services/article-generator.js'

describe('normalizeMarkdown', () => {
  it('strips preamble before the first H1 and notes it', () => {
    const r = normalizeMarkdown('好的，这是你要的文章：\n\n# 真正的标题\n\n正文第一段。')
    expect(r.markdown.startsWith('# 真正的标题')).toBe(true)
    expect(r.notes).toContain('已移除标题前的前言')
  })

  it('keeps a whole fenced block that starts with an H1 without notes', () => {
    const r = normalizeMarkdown('```markdown\n# 标题\n\n正文。\n```')
    expect(r.markdown).toBe('# 标题\n\n正文。')
    expect(r.notes).toEqual([])
  })

  it('removes a dangling closing fence left after stripping a fenced preamble', () => {
    const r = normalizeMarkdown('这是说明\n```markdown\n# 标题\n\n正文。\n```')
    expect(r.markdown).toBe('# 标题\n\n正文。')
    expect(r.notes).toContain('已移除标题前的前言')
    expect(r.markdown.endsWith('```')).toBe(false)
  })

  it('inserts a fallback title when there is no H1', () => {
    const r = normalizeMarkdown('只有正文，没有标题。', '兜底标题')
    expect(r.markdown.startsWith('# 兜底标题')).toBe(true)
    expect(r.markdown).toContain('只有正文，没有标题。')
    expect(r.notes).toContain('已自动补充标题')
  })

  it('uses the default title when no H1 and no fallback', () => {
    const r = normalizeMarkdown('一些内容。')
    expect(r.markdown.startsWith('# 未命名文章')).toBe(true)
  })

  it('is idempotent for already-normalized input', () => {
    const input = '# 标题\n\n正文一。\n\n正文二。'
    const first = normalizeMarkdown(input)
    expect(first.markdown).toBe(input)
    expect(first.notes).toEqual([])
    const second = normalizeMarkdown(first.markdown)
    expect(second.markdown).toBe(first.markdown)
    expect(second.notes).toEqual([])
  })

  it('throws on empty content', () => {
    expect(() => normalizeMarkdown('   \n  ')).toThrow('模型未返回可用成稿')
  })

  it('property: output begins with the H1 and nothing non-space precedes it', () => {
    const preambles = ['', '随便说一句\n', '## 小标题先出现\n\n', '```\n', 'foo bar\n\n\n']
    for (const pre of preambles) {
      const r = normalizeMarkdown(pre + '# 命中标题\n\n正文。')
      const idx = r.markdown.indexOf('# 命中标题')
      expect(idx).toBeGreaterThanOrEqual(0)
      expect(r.markdown.slice(0, idx).trim()).toBe('')
    }
  })
})
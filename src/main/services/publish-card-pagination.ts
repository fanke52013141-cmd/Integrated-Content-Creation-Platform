import MarkdownIt from 'markdown-it'
import type { CardPage, CardPublishForm } from '../../shared/publish-cards.js'

const markdownEngine = new MarkdownIt({ html: false })
const LINES_PER_PAGE = 14
const LINE_WIDTH = 42 // ~21 full-width characters; leave room for overflow and fallback fonts.
const MAX_BODY_PAGES = 19

export function paginatePublishArticle(markdown: string) {
  let title = ''
  let pendingHeading = 0
  const lines: string[] = []
  const gap = () => { if (lines.length && lines.at(-1) !== '') lines.push('') }
  for (const token of markdownEngine.parse(markdown, {})) {
    if (token.type === 'heading_open') pendingHeading = Number(token.tag.slice(1))
    if (token.type === 'heading_close') pendingHeading = 0
    if (token.type === 'inline') {
      const text = (token.children ?? []).map(child => {
        if (child.type === 'text' || child.type === 'code_inline') return child.content
        if (child.type === 'softbreak' || child.type === 'hardbreak') return '\n'
        if (child.type === 'image') return child.content ? `［图片：${child.content}］` : '［图片］'
        return ''
      }).join('')
      if (!title && pendingHeading === 1 && !lines.length) { title = text.trim(); continue }
      if (text.trim()) {
        if (pendingHeading) gap()
        lines.push(...text.split('\n'))
      }
    } else if (token.type === 'fence' || token.type === 'code_block') {
      gap()
      lines.push(...token.content.trimEnd().split('\n'))
      gap()
    } else if (token.type === 'paragraph_close') {
      // Avoid alternating empty lines for tight Markdown lists.
      if (!token.hidden) gap()
    } else if (token.type === 'hr') {
      gap()
    }
  }
  title ||= '未命名文章'
  const text = lines.join('\n').trim()
  if (!text) throw new Error('文章没有可分页的正文')
  const wrapped = text.split('\n').flatMap(line => wrapLine(line))
  const pageTexts: string[] = []
  while (wrapped.length) {
    const page = wrapped.splice(0, LINES_PER_PAGE).join('\n').trim()
    if (page) pageTexts.push(page)
    while (wrapped[0] === '') wrapped.shift()
    if (pageTexts.length > MAX_BODY_PAGES) throw new Error('原文超过 20 张卡片容量，未截断正文。请分篇制作或改用 AI 提炼要点')
  }
  const groupTitle = sliceText(title, 64)
  const pages: Array<Omit<CardPage, 'id'>> = [
    { type: 'cover', title: groupTitle, text: '' },
    ...pageTexts.map((body, index): Omit<CardPage, 'id'> => ({ type: 'point', title: `正文 ${index + 1} / ${pageTexts.length}`, text: body }))
  ]
  const form = (maxTitle: number): CardPublishForm => ({ title: sliceText(title, maxTitle), body: '', topics: '', digest: '' })
  return { title: groupTitle, pages, forms: { xiaohongshu: { ...form(20), body: sliceText(text.replace(/\s+/g, ' '), 300) }, 'wechat-newspic': form(32) } }
}

function sliceText(text: string, limit: number): string {
  return Array.from(text).slice(0, limit).join('')
}

function wrapLine(line: string): string[] {
  const pieces: string[] = []
  let width = 0
  let chunk = ''
  for (const character of line.replace(/\t/g, '  ')) {
    const size = /^[\x00-\x7f]$/.test(character) ? 1 : 2
    if (width + size > LINE_WIDTH) {
      pieces.push(chunk)
      width = 0
      chunk = ''
    }
    chunk += character
    width += size
  }
  pieces.push(chunk)
  return pieces
}

import MarkdownIt from 'markdown-it'
import type { LayoutParagraphAnnotation } from './contracts.js'

const parser = new MarkdownIt()
const componentMarker = /^\s*:::(?:\s*(?:tip|warn|key|ok|note|lead|hero)\b|\s*$)/i

export function layoutParagraphs(markdown: string): Array<{ startLine: number; endLine: number; text: string }> {
  const source = markdown.replace(/\r\n?/g, '\n')
  const lines = source.split('\n')
  const tokens = parser.parse(source, {})
  const paragraphs: Array<{ startLine: number; endLine: number; text: string }> = []
  let insideComponent = false
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]
    if (token.type !== 'paragraph_open' || token.level !== 0 || !token.map) continue
    const [startLine, endLine] = token.map
    const paragraphLines = lines.slice(startLine, endLine)
    const markers = paragraphLines.filter(line => componentMarker.test(line))
    const eligible = !insideComponent && !markers.length
    for (const marker of markers) {
      if (marker.trim() === ':::') insideComponent = false
      else insideComponent = true
    }
    if (!eligible) continue
    const inline = tokens[index + 1]?.children ?? []
    if (!inline.some(child => ['text', 'code_inline'].includes(child.type) && child.content.trim())) continue
    const value = paragraphLines.join('\n')
    if (/^\s*\[\[(toc|secnum)\]\]\s*$/i.test(value)) continue
    paragraphs.push({ startLine, endLine, text: value })
  }
  return paragraphs
}

export function resolveLayoutAnnotations(markdown: string, items: readonly LayoutParagraphAnnotation[]): Array<{ start: number; end: number; kind: LayoutParagraphAnnotation['kind'] }> {
  if (!items.length) return []
  const paragraphs = new Map(layoutParagraphs(markdown).map(paragraph => [paragraph.startLine, paragraph]))
  const lineStarts = [0, ...[...markdown.matchAll(/\n/g)].map(match => match.index + 1)]
  const seen = new Set<number>()
  return items.map(item => {
    const block = paragraphs.get(item.startLine)
    if (!block || seen.has(item.startLine)) throw new Error('有段落标注已失效，请重新确认后排版')
    seen.add(item.startLine)
    // 使用与 articleBlocks 一样的右边界，保证同段配图在组件闭合以后插入。
    const text = block.text.trimEnd()
    const start = lineStarts[block.startLine]
    return { start, end: start + text.length, kind: item.kind }
  })
}

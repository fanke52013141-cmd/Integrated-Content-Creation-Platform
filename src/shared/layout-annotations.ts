import MarkdownIt from 'markdown-it'
import { LAYOUT_ANNOTATION_KINDS, type LayoutParagraphAnnotation, type LayoutPlan } from './contracts.js'
import { installLayoutBlockRules } from './layout-block-rules.js'

const parser = new MarkdownIt()
installLayoutBlockRules(parser)
type Annotations = NonNullable<LayoutPlan['annotations']>
type Kind = LayoutParagraphAnnotation['kind']
export const ANNOTATION_LABELS: Record<Kind, string> = {
  lead: '引言', key: '重点', tip: '建议', warn: '提醒', note: '说明', ok: '结论', hero: '金句'
}
export const ANNOTATION_OPTIONS = LAYOUT_ANNOTATION_KINDS.map(value => ({ value, label: ANNOTATION_LABELS[value] }))
export function isAnnotationKind(value: string): value is Kind {
  return LAYOUT_ANNOTATION_KINDS.some(kind => kind === value)
}

export interface LayoutParagraph { startLine: number; endLine: number; text: string; displayText: string; semantic: boolean }

export function layoutParagraphs(markdown: string): LayoutParagraph[] {
  const source = markdown.replace(/\r\n?/g, '\n')
  const lines = source.split('\n')
  const tokens = parser.parse(source, {})
  const paragraphs: LayoutParagraph[] = []
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]
    // 标题、表格、引用、列表、围栏和用户已标注的组件一律不进入普通段落池。
    if (token.type !== 'paragraph_open' || token.level !== 0 || !token.map) continue
    const [startLine, endLine] = token.map
    const paragraphLines = lines.slice(startLine, endLine)
    if (paragraphLines.some(line => /^\s*:::/.test(line))) continue
    const inline = tokens[index + 1]?.children ?? []
    if (!inline.some(child => ['text', 'code_inline'].includes(child.type) && child.content.trim())) continue
    // 保留旧手工标注可复现性；AI 不接收图文混排中的图片、纯代码或疑似破损表格。
    const semantic = !inline.some(child => child.type === 'image')
      && inline.some(child => child.type === 'text' && child.content.trim())
      && !paragraphLines.some(line => line.includes('|') && line.includes('-') && /^[\s:|-]+$/.test(line))
    const displayText = inline.map(child => {
      if (child.type === 'softbreak' || child.type === 'hardbreak') return ' '
      return child.content
    }).join('').replace(/\s+/g, ' ').trim()
    paragraphs.push({ startLine, endLine, text: paragraphLines.join('\n'), displayText, semantic })
  }
  return paragraphs
}

export function resolveLayoutAnnotations(markdown: string, items: readonly LayoutParagraphAnnotation[]) {
  if (!items.length) return []
  const paragraphs = new Map(layoutParagraphs(markdown).map(paragraph => [paragraph.startLine, paragraph]))
  const lineStarts = [0, ...[...markdown.matchAll(/\n/g)].map(match => match.index + 1)]
  const seen = new Set<number>()
  return items.map(item => {
    const block = paragraphs.get(item.startLine)
    if (!block || seen.has(item.startLine) || !isAnnotationKind(item.kind) || (item.anchor !== undefined && !block.semantic)) {
      throw new Error('有段落标注已失效，请重新确认后排版')
    }
    seen.add(item.startLine)
    // 使用与 articleBlocks 一样的右边界，保证同段配图在组件闭合以后插入。
    const start = lineStarts[block.startLine]
    return { ...item, start, end: start + block.text.trimEnd().length }
  })
}

/** 只补空白位置。已有选择先占容量，不能让第 50 条手动标注被一批 AI 建议挤掉。 */
export function mergeLayoutSuggestions(
  version: string, current: Annotations | undefined, suggestions: Annotations
): Annotations {
  if (suggestions.articleVersionId !== version || (current && current.articleVersionId !== version)) {
    throw new Error('正文已有新版本，请重新获取段落标注')
  }
  const items = [...(current?.items ?? [])]
  const locked = new Set([...items.map(item => item.startLine), ...(current?.ignoredStartLines ?? [])])
  for (const item of suggestions.items) {
    if (items.length >= 50) break
    if (locked.has(item.startLine) || !isAnnotationKind(item.kind)) continue
    locked.add(item.startLine)
    items.push(item)
  }
  return { ...current, articleVersionId: version, items: items.sort((a, b) => a.startLine - b.startLine) }
}

/** 删除单条表示「该段保留普通正文」；下次补标时尊重选择。全量重置则直接移除 annotations。 */
export function editLayoutAnnotations(current: Annotations, items: LayoutParagraphAnnotation[]): Annotations {
  const ignored = new Set([...(current.ignoredStartLines ?? []), ...current.items.map(item => item.startLine)])
  for (const item of items) ignored.delete(item.startLine)
  return { articleVersionId: current.articleVersionId, items, ...(ignored.size ? { ignoredStartLines: [...ignored] } : {}) }
}

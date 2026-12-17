import { createHash } from 'node:crypto'
import type { MarkdownIt, Token } from 'markdown-it'
import type { LayoutStructureBlock, LayoutStructureSnapshot, LayoutViolation } from '../../shared/contracts.js'

type Block = Omit<LayoutStructureBlock, 'id' | 'children'> & {
  /** 叶子块保留完整 token；容器只保留首尾，内容由 children 递归给出。均只在内存中存在。 */
  tokens: Token[]
  children?: Block[]
}

export interface LayoutDocument {
  title: string
  blocks: Block[]
  warnings: LayoutViolation[]
  plainText: string
  tokens: Token[]
}

/** 解析一次。HTML、纯文、快照共用同一棵树；不从 HTML 倒推原文，也不重写文章。 */
export function parseLayoutStructure(markdown: string, md: MarkdownIt, themeId?: string): LayoutDocument {
  const source = markdown.replace(/\r\n?/g, '\n')
  const lines = source.split('\n')
  const tokens = md.parse(source, { themeId })
  const warnings: LayoutViolation[] = []
  let title: string | undefined
  let cursor = 0

  function readBlocks(): Block[] {
    const nodes: Block[] = []
    while (cursor < tokens.length && tokens[cursor].nesting !== -1) {
      const first = tokens[cursor++]
      const range = first.map ?? [0, 0]
      const block: Block = { kind: 'paragraph', lines: range, tokens: [first] }
      nodes.push(block)
      switch (first.type) {
        case 'blockquote_open': block.kind = 'quote'; break
        case 'ordered_list_open':
          block.start = Number(first.attrGet('start') ?? 1)
          block.kind = 'list'
          break
        case 'bullet_list_open': block.kind = 'list'; break
        case 'list_item_open': block.kind = 'item'; break
        case 'layout_component_open':
          if (first.info === 'lead' || first.info === 'hero') block.kind = first.info
          else { block.kind = 'callout'; block.role = first.info as Block['role'] }
          break
        case 'hr': block.kind = 'divider'; break
        case 'layout_toc': block.kind = 'toc'; break
        case 'layout_secnum': block.kind = 'sectionNumbers'; break
        case 'code_block':
        case 'fence': block.kind = 'code'; break
        case 'heading_open':
        case 'paragraph_open':
        case 'table_open': {
          // 表格内部 tr、td 与行内 token 不逐格入库，维持原有对齐、链接和图片顺序。
          while (cursor < tokens.length) {
            const next = tokens[cursor++]
            block.tokens.push(next)
            if (next.nesting === -1 && next.level === first.level) break
          }
          if (first.type === 'heading_open') {
            block.level = Number(first.tag.slice(1))
            block.kind = first.level === 0 && block.level === 1 && title === undefined ? 'title' : 'heading'
            if (block.kind === 'title') title = md.renderer.renderInlineAsText(block.tokens[1].children ?? [], md.options, {}).trim() || '未命名文章'
          } else if (first.type === 'table_open') {
            block.kind = 'table'
            checkTable(block, lines, warnings)
          } else {
            const inline = block.tokens[1]
            if (inline.children?.length === 1 && inline.children[0].type === 'image') block.kind = 'image'
            // 表头与分隔行列数不同会让 markdown-it 直接生成段落，不能只检查 table_open。
            if (looksLikeBrokenTable(inline.content)) {
              asRaw(block, lines, warnings, 'table-header', '表头和分隔行不匹配', '请核对表头和分隔行的列数。')
            } else if (/^:::[ \t]*\w+/m.test(inline.content)) {
              asRaw(block, lines, warnings, 'component-unrecognized', '卡片语法未识别或没有闭合', '请检查卡片类型和独立一行的 ::: 结束标记。')
            }
          }
          collectImages(block, md)
          continue
        }
      }
      if (first.nesting === 1) {
        block.children = readBlocks()
        block.tokens.push(tokens[cursor++])
      }
    }
    return nodes
  }

  const blocks = readBlocks()
  const body = blocks.filter(block => block.kind !== 'title')
  const output: Token[] = []
  function emit(block: Block): void {
    if (block.children) {
      output.push(block.tokens[0])
      block.children.forEach(emit)
      output.push(block.tokens[1])
    } else {
      for (const token of block.tokens) output.push(token)
    }
  }
  body.forEach(emit)
  return {
    title: title ?? '未命名文章', blocks, warnings, tokens: output,
    plainText: body.map(plainBlock).filter(Boolean).join('\n\n').trim()
  }
}

function collectImages(block: Block, md: MarkdownIt): void {
  for (const token of block.tokens) {
    for (const image of token.children ?? []) {
      if (image.type !== 'image') continue
      const url = String(image.attrGet('src') ?? '')
      const file = /^moliu-asset:\/\/assets\/([^/?#]{1,256})$/i.exec(url)?.[1]
      const alt = md.renderer.renderInlineAsText(image.children ?? [], md.options, {}).trim()
      const caption = String(image.attrGet('title') ?? '').trim()
      // 长文本仍在源稿和最终产物里；索引只收短图注，不复制 data URI 或长签名地址。
      block.images ??= []
      block.images.push({
        source: file ? 'asset' : /^data:/i.test(url) ? 'embedded' : 'external',
        ...(file ? { assetFileName: file } : {}),
        ...(alt.length <= 300 ? { alt } : {}),
        ...(caption && caption !== alt && caption.length <= 300 ? { caption } : {})
      })
    }
  }
}

function looksLikeBrokenTable(content: string): boolean {
  const lines = content.split('\n')
  return lines.some((line, i) => i > 0 && lines[i - 1].includes('|') && line.includes('|') &&
    line.includes('-') && /^[\s:|-]+$/.test(line))
}

/** 与 markdown-it 对齐：紧挨反斜杠的管道属于单元格内容，首尾空段是外框而不是列。 */
function countCells(source: string): number {
  const cells = source.replace(/^(?:\s*>\s*)+/, '').trim().split(/(?<!\\)\|/)
  if (cells[0] === '') cells.shift()
  if (cells.at(-1) === '') cells.pop()
  return cells.length
}

function checkTable(block: Block, lines: string[], warnings: LayoutViolation[]): void {
  const columns = block.tokens.filter(token => token.type === 'th_open').length
  const [start, end] = block.lines
  for (let i = start + 2; i < end; i++) {
    const count = countCells(lines[i])
    if (count === columns) continue
    // markdown-it 默认填补缺列、静默丢弃多列；这里必须从原行取回被吞掉的值。
    asRaw(block, lines, warnings, 'table-row-width',
      `表格第 ${i - start} 行有 ${count} 列，表头为 ${columns} 列`, '请补齐列数，单元格中的竖线写作 \\|。')
    return
  }
  block.columns = columns
  block.rows = end - start - 2
  if (columns > 4) warnings.push({
    level: 'warn', rule: 'table-wide', message: `第 ${start + 1} 行的表格有 ${columns} 列，手机上可能显示不全。`,
    hint: '请在手机预览中核对列宽，必要时拆成两张表。'
  })
}

function asRaw(block: Block, lines: string[], warnings: LayoutViolation[], rule: string, reason: string, hint: string): void {
  const [start, end] = block.lines
  const token = block.tokens[0]
  token.type = 'layout_raw'
  token.nesting = 0
  token.content = lines.slice(start, end).join('\n')
  token.hidden = false
  block.tokens = [token]
  block.kind = 'raw'
  warnings.push({ level: 'warn', rule, message: `第 ${start + 1} 行起：${reason}，已按原文显示。`, hint })
}

function plainInline(children: Token[]): string {
  let result = ''
  let link: { start: number; url: string } | undefined
  for (const child of children) {
    switch (child.type) {
      case 'text':
      case 'code_inline': result += child.content; break
      case 'softbreak':
      case 'hardbreak': result += '\n'; break
      case 'image': {
        const alt = plainInline(child.children ?? [])
        const caption = String(child.attrGet('title') ?? '').trim()
        result += `[图：${caption || alt}]`
        break
      }
      case 'link_open': link = { start: result.length, url: String(child.attrGet('href') ?? '') }; break
      case 'link_close':
        if (link?.url && link.url !== result.slice(link.start)) result += `（${link.url}）`
        link = undefined
    }
  }
  return result
}

function plainBlock(block: Block): string {
  if (block.kind === 'list') {
    return (block.children ?? []).map((child, index) => {
      const marker = block.start === undefined ? '· ' : `${block.start + index}. `
      return marker + plainBlock(child).replaceAll('\n', '\n  ')
    }).join('\n')
  }
  if (block.children) return block.children.map(plainBlock).filter(Boolean).join(block.kind === 'item' ? '\n' : '\n\n')
  if (block.kind === 'code' || block.kind === 'raw') return block.tokens[0].content.replace(/\n$/, '')
  if (block.kind === 'divider') return '---'
  if (block.kind === 'table') {
    const rows: string[][] = []
    for (const token of block.tokens) {
      if (token.type === 'tr_open') rows.push([])
      else if (token.type === 'inline') rows.at(-1)?.push(plainInline(token.children ?? []))
    }
    return rows.map(row => row.join(' | ')).join('\n')
  }
  return plainInline(block.tokens[1]?.children ?? [])
}

/** 相同正文版本、编排、不同主题共用 ID。修改原文或插图编排时不可按旧下标盲目写回。 */
export function snapshotLayoutStructure(doc: LayoutDocument, articleVersionId: string, markdown: string): LayoutStructureSnapshot {
  const namespace = createHash('sha256').update(articleVersionId).update('\0').update(markdown).digest('hex').slice(0, 12)
  let index = 0
  function snapshot({ tokens: _tokens, children, ...meta }: Block): LayoutStructureBlock {
    return { id: `${namespace}:${index++}`, ...meta, ...(children ? { children: children.map(snapshot) } : {}) }
  }
  return { version: 1, articleVersionId, blocks: doc.blocks.map(snapshot), ...(doc.warnings.length ? { warnings: doc.warnings } : {}) }
}

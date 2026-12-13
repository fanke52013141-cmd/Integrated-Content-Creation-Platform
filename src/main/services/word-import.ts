import { createHash, randomUUID } from 'node:crypto'
import { load } from 'cheerio'
import type { AnyNode, Element } from 'domhandler'
import mammoth from 'mammoth'
import { inspectWordArchive } from './word-archive.js'

export interface WordImage {
  fileName: string
  alt: string
  data: Buffer
}

/** 合并坐标从 0 开始，含第一行。坐标仅用于回溯导入版本，不能盲套给已修改的文章。 */
export interface WordTable {
  markdownSha256: string
  rows: number
  columns: number
  spans: Array<{ row: number; col: number; rowSpan: number; colSpan: number }>
}

const MiB = 1024 * 1024
const skippedImage = 'DOCX 外链、损坏或不支持的图片已保留文字占位，未下载外部资源；请补入 10MB 以内的 PNG/JPG'

function safeLink(value: string): string | undefined {
  if (/moliu-asset:/i.test(value) || !/^(?:https?:\/\/|mailto:)/i.test(value) || /[\x00-\x20\x7f<>"\\]/.test(value)) return
  try {
    const url = new URL(value)
    if (url.username || url.password) return
    return value.replace(/[()|[\]]/g, encodeMarkdownDelimiter)
  } catch { return }
}

function encodeMarkdownDelimiter(char: string): string {
  return '%' + char.charCodeAt(0).toString(16).toUpperCase()
}

/** 输入文字不能变成新的 Markdown 指令、图片、原始 HTML 或应用内资源引用。 */
function literal(text: string): string {
  return text.replace(/[\r\n\t]+/g, ' ').replace(/\x00/g, '')
    .replace(/moliu-asset:\/\//gi, 'moliu-asset：//')
    .replace(/&(?=#(?:x[0-9a-f]+|\d+);|[a-z][a-z0-9]*;)/gi, '&amp;').replace(/[!\\*\x60~[\]<>|]/g, '\\$&')
    .replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, '\\_')
    .replace(/^(\s*)(#{1,6}|:::|[-+](?=\s)|-{3,}|={3,})/, '$1\\$2')
    .replace(/^(\s*\d{1,9})([.)])(?=\s)/, '$1\\$2')
}

function wordMarkup(html: string, warnings: Set<string>, assets = new Map<string, WordImage>(), numbers: number[] = []) {
  const $ = load(html, {}, false)
  $('script,style,iframe,object,embed,form,svg,math,template,link,meta,base').remove()
  const tables: WordTable[] = []
  if (numbers.length) {
    const items = $('ol > li')
    if (items.length === numbers.length) {
      items.each((i, li) => { $(li).attr('value', String(numbers[i])) })
    } else warnings.add('Word 编号与实际列表条数不符，已按普通列表导入，请核对起始序号')
  }

  // 仅合并单图紧邻的明确题注。题注与替代文本不同时，使用标准 Markdown 图片 title。
  const captions = new Map<Element, string>()
  $('p,figure').each((_, paragraph) => {
    const p = $(paragraph)
    const img = p.children('img')
    if (img.length !== 1) return
    const caption = p.is('figure') ? p.children('figcaption') : p.next('p,figcaption')
    const text = caption.text().trim()
    if (!text || caption.children().length || (p.is('p') && (p.text().trim() || p.children().length !== 1))) return
    if (!caption.is('figcaption,.word-caption') && !/^图\s*\d{1,4}[:：、.． 　]/.test(text)) return
    captions.set(img[0], text)
    caption.remove()
  })

  function render(node: AnyNode, depth = 0): string {
    if (depth > 64) throw new Error('Word 内容嵌套过深，请简化文档后再导入')
    if (node.type === 'text') return literal(node.data)
    if (node.type !== 'tag') return ''
    const tag = node.name
    const children = () => node.children.map(child => render(child, depth + 1)).join('')
    if (tag === 'table') return table(node, depth)
    if (tag === 'ol' || tag === 'ul') {
      let next = ordinal(node.attribs.start, 1)
      let delimiter = '.'
      const lines = $(node).children('li').toArray().map((item, i) => {
        const value = ordinal(item.attribs.value, next)
        // 同级列表重新计数时切换 Markdown 分隔符，避免渲染器合并为同一序列。
        if (i && value !== next) delimiter = delimiter === '.' ? ')' : '.'
        next = value + 1
        const prefix = tag === 'ol' ? `${value}${delimiter} ` : '- '
        const body = render(item, depth + 1).trim()
        return prefix + body.replace(/\n(?=.)/g, '\n' + ' '.repeat(prefix.length))
      })
      return '\n\n' + lines.join('\n') + '\n\n'
    }
    if (tag === 'img') {
      const asset = assets.get(node.attribs.src)
      const originalAlt = node.attribs.alt?.trim() ?? ''
      const caption = captions.get(node) ?? ''
      const alt = originalAlt || caption
      if (!asset) {
        warnings.add(skippedImage)
        return '【图片待补' + (alt ? '：' + literal(caption || alt) : '') + '】'
      }
      if (!asset.alt) asset.alt = alt.slice(0, 500)
      const title = caption && caption !== alt ? ' "' + literal(caption).replace(/"/g, '\\"') + '"' : ''
      return `![${literal(alt)}](moliu-asset://assets/${asset.fileName}${title})`
    }
    if (tag === 'br') return '  \n'
    if (tag === 'hr') return '\n\n---\n\n'
    const inner = children()
    if (/^h[1-6]$/.test(tag)) return `\n\n${'#'.repeat(Number(tag[1]))} ${inner.trim()}\n\n`
    if (['p', 'div', 'article', 'section', 'figure', 'figcaption'].includes(tag)) return `\n\n${inner.trim()}\n\n`
    if (tag === 'blockquote') return '\n\n' + inner.trim().replace(/^/gm, '> ') + '\n\n'
    if (tag === 'a' && node.attribs.href) {
      const href = safeLink(node.attribs.href.trim())
      if (href) return `[${inner}](${href})`
      warnings.add('非网页、非邮箱或不安全的链接已转为普通文字')
    }
    if (['sub', 'sup', 'u', 'mark'].includes(tag)) warnings.add('上下标、下划线或荧光标记已保留文字，特殊样式请核对')
    const marker = /^(strong|b)$/.test(tag) ? '**' : /^(em|i)$/.test(tag) ? '*' : /^(del|s|strike)$/.test(tag) ? '~~' : ''
    if (!marker || !inner.trim()) return inner
    return inner.replace(inner.trim(), () => marker + inner.trim() + marker)
  }

  function table(node: Element, depth: number): string {
    const rows = $(node).find('tr').filter((_, row) => $(row).closest('table')[0] === node).toArray()
    const cells: string[][] = rows.map(() => [])
    const spans: WordTable['spans'] = []
    let width = 0
    if (rows.length > 10000) throw new Error('Word 表格行数过多，请拆分后导入')
    rows.forEach((row, r) => {
      let col = 0
      $(row).children('td,th').each((_, cell) => {
        while (cells[r][col] !== undefined) col++
        const colSpan = Number(cell.attribs.colspan ?? 1)
        const rowSpan = Number(cell.attribs.rowspan ?? 1)
        if (!Number.isSafeInteger(rowSpan) || !Number.isSafeInteger(colSpan) || rowSpan < 1 || colSpan < 1 ||
            r + rowSpan > rows.length || col + colSpan > 128 || (col + colSpan) * rows.length > 50000) {
          throw new Error('Word 表格过大或合并范围异常，请检查并拆分表格')
        }
        for (let y = r; y < r + rowSpan; y++) {
          for (let x = col; x < col + colSpan; x++) {
            if (cells[y][x] !== undefined) throw new Error('Word 表格存在重叠合并区域，请检查后导入')
            cells[y][x] = ''
          }
        }
        if (colSpan > 1 || rowSpan > 1) spans.push({ row: r, col, rowSpan, colSpan })
        const text = render(cell, depth + 1).trim()
        if (text.includes('\n')) warnings.add('表格内的多段内容已用分隔符排在同一行，请核对')
        cells[r][col] = text.replace(/\s*\n\s*/g, ' / ')
        col += colSpan
        width = Math.max(width, col)
      })
    })
    if (!width) return ''
    if ($(node).parents('table').length) {
      warnings.add('嵌套表格已转为单元格内的分隔文字，请与原件核对')
      return cells.map(row => row.join(' · ')).join(' / ')
    }
    if (spans.length) warnings.add('合并单元格已展开为普通表格，内容保留在左上格，覆盖位置留空；请核对表头与行列')
    if (!$(node).find('th').length) warnings.add('Word 表格首行按表头显示')
    const lines = cells.map(row => '| ' + Array.from({ length: width }, (_, i) => row[i] ?? '').join(' | ') + ' |')
    lines.splice(1, 0, '| ' + Array(width).fill('---').join(' | ') + ' |')
    const gfm = lines.join('\n')
    tables.push({ rows: rows.length, columns: width, spans, markdownSha256: createHash('sha256').update(gfm).digest('hex') })
    return '\n\n' + gfm + '\n\n'
  }

  const markdown = $.root().contents().toArray().map(node => render(node)).join('').replace(/\n{3,}/g, '\n\n').trim()
  return { markdown, tables }
}

function ordinal(raw: string | undefined, fallback: number): number {
  return raw && /^\d{1,9}$/.test(raw) ? Number(raw) : fallback
}

export function htmlToMarkdown(html: string): string {
  return wordMarkup(html, new Set()).markdown
}

export async function docxToMarkdown(buffer: Buffer, includeImages = true) {
  const warnings = new Set<string>()
  const numbers = await inspectWordArchive(buffer, warnings)
  const images = new Map<string, WordImage>()
  let seen = 0
  let total = 0
  const result = await mammoth.convertToHtml({ buffer }, {
    externalFileAccess: false,
    includeEmbeddedStyleMap: false,
    styleMap: ['p.Title => h1:fresh', 'p.Quote => blockquote > p:fresh', 'p.IntenseQuote => blockquote > p:fresh',
      'p.Caption => p.word-caption:fresh', 'u => u', 'highlight => mark',
      "p[style-name='标题'] => h1:fresh", "p[style-name='引用'] => blockquote > p:fresh", "p[style-name='题注'] => p.word-caption:fresh",
      ...[1, 2, 3, 4, 5, 6].flatMap(i => ["p[style-name='标题 " + i + "'] => h" + i + ":fresh", "p[style-name='标题" + i + "'] => h" + i + ":fresh"])],
    convertImage: mammoth.images.imgElement(async image => {
      if (!includeImages) {
        warnings.add('当前环境未启用图片服务，Word 图片暂无法保存')
        return { src: '' }
      }
      if (++seen > 64 || total >= 15 * MiB) {
        warnings.add('DOCX 图片超过单次上限（64 张、合计 15MB），超出部分需手动补入')
        return { src: '' }
      }
      if (!/^image\/(?:png|jpe?g)$/i.test(image.contentType)) return { src: '' }
      const data = await image.readAsBuffer().catch(() => null)
      if (!data) return { src: '' }
      total += data.length
      if (data.length < 24 || data.length > 10 * MiB) return { src: '' }
      if (total > 15 * MiB) {
        warnings.add('DOCX 图片合计超过 15MB，超出部分需手动补入')
        return { src: '' }
      }
      const ext = data.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) && data.toString('ascii', 12, 16) === 'IHDR'
        ? '.png' : data[0] === 255 && data[1] === 216 && data[2] === 255 ? '.jpg' : ''
      if (!ext) return { src: '' }
      const key = createHash('sha256').update(data).digest('hex')
      if (!images.has(key)) images.set(key, { fileName: randomUUID() + ext, alt: '', data })
      return { src: key }
    })
  })
  if (result.messages.length) warnings.add(`Word 有 ${result.messages.length} 条格式或内容转换提示，请对照原件核对`)
  const { markdown, tables } = wordMarkup(result.value, warnings, images, numbers)
  return { markdown, tables, messages: result.messages.length, warnings: [...warnings], images: [...images.values()] }
}

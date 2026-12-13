import type { MarkdownIt, Token } from 'markdown-it'

/**
 * 版式组件：把 Markdown 语法映射为适合公众号的版式块。
 *
 * 设计原则（三条，都是从踩坑里总结的）：
 *
 * 1. **语法要 AI 可确定性生成**。不用需要嵌套或参数的复杂语法，
 *    避免模型写出半个语法导致渲染失败。
 *
 * 2. **降级友好**。组件解析失败时必须退回基础 Markdown 渲染，
 *    而不是抛错——一篇文章因为一个符号渲染不出来是灾难。
 *
 * 3. **不用虚线框做强调**。四周虚线框笨重抢戏，只留给"待补素材"占位。
 *    强调一律用左竖条或药丸标签。
 *
 * 通过 markdown-it 的块规则识别组件。内容与普通正文走同一个解析器，
 * 保留行号、围栏、引用和嵌套列表；不再把某个用户可输入的段落文字当作占位符。
 *
 * 语法约定：
 *   ::: tip 提示内容      → 提示块（tip / warn / key / ok / note）
 *   ::: lead 引言内容      → 引言卡
 *   ::: hero 金句内容      → 金句卡（居中强化的核心观点）
 *   [[toc]]              → 目录（按二三级标题自动生成）
 *   [[secnum]]           → 章节自动编号（h2 → 一、二…；h3 → 1. 2.…）
 *   ---（独立成段）      → 装饰分割线
 */

/** 组件语法说明。展示给用户，让"能用什么"是可发现的 */
export const LAYOUT_COMPONENT_SYNTAX: Array<{ syntax: string; result: string }> = [
  { syntax: '::: lead 引言内容\n:::', result: '引言卡（开篇核心判断）' },
  { syntax: '::: hero 金句内容\n:::', result: '金句卡（居中强化的核心观点）' },
  { syntax: '::: tip 提示内容\n:::', result: '提示块，标签为「提示」' },
  { syntax: '::: warn 注意内容\n:::', result: '提示块，标签为「注意」' },
  { syntax: '::: key 重点内容\n:::', result: '提示块，标签为「重点」' },
  { syntax: '::: ok 结论内容\n:::', result: '提示块，标签为「结论」' },
  { syntax: '::: note 旁注内容\n:::', result: '提示块，标签为「旁注」' },
  { syntax: '[[toc]]', result: '目录（自动汇总二三级标题）' },
  { syntax: '[[secnum]]', result: '章节自动编号（h2 → 一、二…；h3 → 1. 2.…）' },
  { syntax: '---', result: '装饰分割线' }
]

const CALLOUT_LABELS: Record<string, string> = {
  tip: '提示',
  warn: '注意',
  key: '重点',
  ok: '结论',
  note: '旁注'
}

const OPEN = /^:::[ \t]*(tip|warn|key|ok|note|lead|hero)(?:[ \t]+(.*))?$/i
const DIRECTIVE = /^\[\[(toc|secnum)\]\]$/i
const TOC_MARKER = '<!--mly-toc-->'

/** 只识别独立块，不在代码围栏或缩进代码中展开组件。html:false 会转义用户输入的同名注释。 */
export function installLayoutComponents(md: MarkdownIt): void {
  md.block.ruler.before('table', 'layout_component', (state, start, end, silent) => {
    if (state.sCount[start] - state.blkIndent >= 4 || state.level !== 0) return false
    const lineAt = (line: number) => state.src.slice(state.bMarks[line] + state.tShift[line], state.eMarks[line]).trimEnd()
    const text = lineAt(start)
    const directive = DIRECTIVE.exec(text)
    if (directive) {
      if (!silent) {
        state.push('layout_' + directive[1].toLowerCase(), '', 0).map = [start, start + 1]
        state.line = start + 1
      }
      return true
    }
    const open = OPEN.exec(text)
    if (!open) return false

    // 不跨越另一个开标签寻找闭标签；围栏示例里的 ::: 不能提前关卡。
    let close = start + 1
    let fence = ''
    for (; close < end; close++) {
      const line = lineAt(close)
      if (fence) {
        if (line.length >= fence.length && line[0] === fence[0] && /^(?:`+|~+)$/.test(line)) fence = ''
        continue
      }
      if (state.sCount[close] >= 4) continue
      fence = /^(`{3,}|~{3,})/.exec(line)?.[0] ?? ''
      if (line === ':::') break
      if (OPEN.test(line)) return false
    }
    if (close >= end) return false
    if (silent) return true

    const inline = open[2] ?? ''
    const first = inline ? start : start + 1
    const rest = state.getLines(start + 1, close, 0, false)
    const body = inline ? inline + '\n' + rest : rest
    if (body.trim()) {
      const token = state.push('layout_component_open', 'section', 1)
      token.map = [start, close + 1]
      token.info = open[1].toLowerCase()
      // 只切块，不提前解析行内语法；正文和组件由同一轮 inline 规则解析，链接定义能跨块引用。
      const inner: Token[] = []
      state.md.block.parse(body, state.md, state.env, inner)
      for (const child of inner) {
        child.level += 1
        if (child.map) child.map = [child.map[0] + first, child.map[1] + first]
        state.tokens.push(child)
      }
      state.push('layout_component_close', 'section', -1)
    }
    state.line = close + 1
    return true
  }, { alt: ['paragraph', 'blockquote'] })

  // 卡片常把报名、缴费等不同事项分行列出。只在卡片内保留可见换行，普通段落仍遵守 Markdown。
  md.core.ruler.after('inline', 'layout_card_breaks', state => {
    let inCard = false
    for (const token of state.tokens) {
      if (token.type === 'layout_component_open') inCard = true
      else if (token.type === 'layout_component_close') inCard = false
      else if (inCard && token.type === 'inline') {
        for (const child of token.children ?? []) if (child.type === 'softbreak') child.type = 'hardbreak'
      }
    }
  })

  md.renderer.rules.layout_component_open = (tokens, index) => {
    const kind = tokens[index].info
    if (kind === 'lead' || kind === 'hero') return `<section class="mly-${kind}">`
    return `<section class="mly-callout"><p class="mly-callout-tag"><span leaf="">${CALLOUT_LABELS[kind]}</span></p>`
  }
  md.renderer.rules.layout_component_close = () => '</section>\n'
  md.renderer.rules.layout_toc = () => '\n' + TOC_MARKER + '\n'
  md.renderer.rules.layout_secnum = () => ''
  md.renderer.rules.layout_raw = (tokens, index) =>
    '<p>' + md.utils.escapeHtml(tokens[index].content).replaceAll('\n', '<br>') + '</p>\n'
}

/** 中文序号：1-10 直取，11 起按「十X」组合（章节编号上限 99，足够长文使用） */
function chineseNumeral(value: number): string {
  const digits = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九']
  if (value <= 0 || value >= 100) return String(value)
  if (value < 10) return digits[value]
  const tens = Math.floor(value / 10)
  const rest = value % 10
  const tensPart = tens === 1 ? '十' : `${digits[tens]}十`
  return rest === 0 ? tensPart : `${tensPart}${digits[rest]}`
}

/**
 * 章节自动编号：h2 → 「一、二、…」，h3 → 「1. 2. …」（每个 h2 内重新计数）。
 * 在 [[secnum]] 占位处触发；编号以独立 span 承载，主色标记，正文标题文字不动。
 * 编号先于目录注入执行，目录条目会自然带上编号。
 */
export function injectSectionNumbers(html: string): string {
  let h2Count = 0
  let h3Count = 0
  return html.replace(/<h([23])(\b[^>]*)>([\s\S]*?)<\/h\1>/g, (whole, level: string, attrs: string, inner: string) => {
    const text = inner.replace(/<[^>]+>/g, '').trim()
    if (!text) return whole
    if (level === '2') {
      h2Count += 1
      h3Count = 0
      return `<h2${attrs}><span class="mly-secnum">${chineseNumeral(h2Count)}、</span>${inner}</h2>`
    }
    h3Count += 1
    return `<h3${attrs}><span class="mly-secnum">${h3Count}. </span>${inner}</h3>`
  })
}

/**
 * 目录注入：在 HTML 层面工作。
 * 微信不支持锚点跳转，但目录仍能起到"结构概览"的作用——
 * 告诉读者这篇文章分几部分、各叫什么，比能否跳转更有价值。
 */
export function injectToc(html: string): string {
  if (!html.includes(TOC_MARKER)) return html

  // 抽取二、三级标题。h2 是主章节，h3 是子节，都值得进目录
  const entries: Array<{ level: number; text: string }> = []
  const headingRe = /<h([23])\b[^>]*>([\s\S]*?)<\/h\1>/g
  let match: RegExpExecArray | null
  while ((match = headingRe.exec(html)) !== null) {
    const text = match[2].replace(/<[^>]+>/g, '').trim()
    if (text) entries.push({ level: Number(match[1]), text })
  }

  // 标题不足 3 个时目录价值不大，移除占位（降级友好）
  if (entries.length < 3) {
    return html.replaceAll(TOC_MARKER, '')
  }

  const items = entries
    .map((entry) => {
      const indent = entry.level === 3 ? 'padding-left:16px;' : ''
      return `<p class="mly-toc-item" style="${indent}"><span leaf="">${entry.text}</span></p>`
    })
    .join('')

  const toc = `<section class="mly-toc"><p class="mly-toc-title"><span leaf="">本文目录</span></p>${items}</section>`
  return html.replaceAll(TOC_MARKER, () => toc)
}

/** 装饰分割线：替代默认 hr 的生硬横线 */
export function decorateDivider(html: string): string {
  return html.replace(/<hr\s*\/?>/g, '<p class="mly-divider"><span leaf="">· · ·</span></p>')
}

/** 兜底：任何残留的自定义标签都不应出现在产物里 */
export function stripCustomTags(html: string): string {
  return html.replace(/<\/?mly-[a-z-]+>/gi, '')
}

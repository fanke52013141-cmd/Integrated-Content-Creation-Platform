import type { MarkdownIt, Token } from 'markdown-it'
import { LAYOUT_ANNOTATION_KINDS } from './contracts.js'

const OPEN = new RegExp(`^:::[ \t]*(${LAYOUT_ANNOTATION_KINDS.join('|')})(?:[ \t]+(.*))?$`, 'i')
const DIRECTIVE = /^\[\[(toc|secnum)\]\]$/i

/** 预选段落和最终渲染必须按同一语法识别卡片、指令、代码与块层级。 */
export function installLayoutBlockRules(md: MarkdownIt): void {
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
}

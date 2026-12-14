import { parse } from 'postcss'

// 可移植版式包是外部 JSON，不能把任意样式拼进 <style>。只接收正文的静态排版规则，
// 不接收资源、脚本、布局定位、嵌套和未知声明；不“抢救”部分合法规则，避免静默丢失。
const target = /^(?:article|section|p|h[1-4]|strong|em|a|blockquote|ul|ol|li|table|thead|tbody|tr|th|td|span|img|figcaption|code|hr|sup|(?:[a-z0-9]+)?\.mly-[a-z0-9-]+)(?::(?:first-child|last-child|nth-child\((?:odd|even|\d+)\)))?$/i
const color = /^(?:#[0-9a-f]{3}(?:[0-9a-f]{3})?|rgb\([\d.,\s%]+\)|hsl\([\d.,\s%]+\)|[a-z]{3,24})$/i
const keywords: Record<string, RegExp> = {
  'font-weight': /^(?:[1-9]00|normal|bold|bolder|lighter)$/,
  'font-style': /^(?:italic|normal|oblique)$/,
  'font-family': /^[\w\s,.\u3400-\u9fff'-]{1,120}$/,
  'text-align': /^(?:left|right|center|justify)$/,
  'text-decoration': /^(?:none|underline|line-through)$/,
  'word-break': /^(?:normal|break-all|break-word|keep-all)$/,
  'overflow-wrap': /^(?:normal|break-word|anywhere)$/,
  'white-space': /^(?:normal|pre-line)$/
}

function within(value: string, min: number, max: number, unit: string): boolean {
  const match = /^(\d*\.?\d+)(px|em|rem|%)?$/.exec(value)
  if (!match) return false
  const n = Number(match[1])
  return n >= min && n <= max && ((match[2] ?? '') === unit || (n === 0 && !match[2]))
}

function portableDeclaration(key: string, value: string): boolean {
  if (Object.hasOwn(keywords, key)) return keywords[key].test(value)
  if (key === 'color' || key === 'background-color' || key === 'background') {
    return color.test(value) && (key !== 'color' || !/^transparent$/i.test(value))
  }
  if (key === 'font-size') return within(value, 10, 48, 'px') || within(value, 0.75, 2, 'em') || within(value, 0.75, 2, 'rem')
  if (key === 'line-height') return within(value, 1.25, 3, '') || within(value, 125, 300, '%')
  if (key === 'letter-spacing') return within(value, 0, 8, 'px') || within(value, 0, 0.4, 'em')
  if (/^(?:text-indent|(?:margin|padding)(?:-left|-right|-top|-bottom)?)$/.test(key)) {
    const parts = value.split(/\s+/)
    return parts.length <= 4 && parts.every(v => v === 'auto' || within(v, 0, 64, 'px') || within(v, 0, 3, 'em'))
  }
  if (/^border(?:-left|-right|-top|-bottom)?(?:-width|-color|-style|-radius)?$/.test(key)) {
    const parts = value.split(/\s+/)
    return parts.length <= 4 && parts.every(v => color.test(v) || within(v, 0, key === 'border-radius' ? 48 : 12, 'px'))
  }
  return false
}

export function assertPortableLayoutCss(css?: string): void {
  if (!css?.trim()) return
  const invalid = (): never => { throw new Error('版式包 CSS 不受支持。请仅使用正文颜色、字体、边距和边框等静态排版规则，请移除链接、脚本、定位、!important 或越界数值。') }
  if (css.length > 20_000 || /[<\\\u0000]/.test(css)) invalid()
  let sheet
  try { sheet = parse(css, { from: undefined }) } catch { return invalid() }
  if (sheet.nodes.length > 256) invalid()
  for (const rule of sheet.nodes) {
    if (rule.type === 'comment') continue
    if (rule.type !== 'rule') return invalid()
    const selectors = rule.selector.split(',')
    if (selectors.length > 16 || !selectors.every(selector => {
      const parts = selector.trim().split(/\s*>\s*|\s+/)
      return parts.length <= 8 && parts.every(part => target.test(part))
    })) invalid()
    for (const decl of rule.nodes) {
      if (decl.type === 'comment') continue
      if (decl.type !== 'decl' || decl.important || !portableDeclaration(decl.prop.toLowerCase(), decl.value)) invalid()
    }
  }
}

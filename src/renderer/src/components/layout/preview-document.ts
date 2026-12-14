import { ensureDarkSafeAccent, MOCK_CONTAINER_ID, WECHAT_BASE_MOCK_CSS } from '../../../../shared/render-measure'
import { sanitizeHtml } from '../../lib.js'

export interface LayoutPreviewOptions {
  /** 暗色预览：正文底色模拟微信暗黑模式的 #191919（近似模拟，微信实际以算法转换为准） */
  dark?: boolean
  /** 暗色模式下把正文里的强调色替换为安全变体（仅预览，正式排版稿不变） */
  accentOverride?: { from: string; to: string }
}

/**
 * 微信稿经内联后没有类名；按语义标签把正文、卡片、引用和表头一起映射到暗色。
 * 只向预览 frame 注入规则，不在 HTML 字符串中替换颜色（正文示例和链接也可能含 hex）。
 */
function darkProofCss(options: LayoutPreviewOptions): string {
  const root = '#' + MOCK_CONTAINER_ID
  const candidate = options.accentOverride?.to
  const accent = candidate && /^#[a-f0-9]{6}$/i.test(candidate)
    ? ensureDarkSafeAccent(candidate, '#303a36', 4.6).color : '#a4dbc4'
  return `
${root} { color: #e2e8e1; background: #191919; }
${root} * { color: inherit !important; background: transparent !important; border-color: #65756b !important; }
${root} :is(h1,h2,h3,h4,th) { color: #f4f7f4 !important; }
${root} :is(section[style*="background"],blockquote,code,tr:nth-child(even) td,h2[style*="background: #"]) { background: #252d29 !important; }
${root} :is(p[style*="inline-block"],th) { color: #f4f7f4 !important; background: #303a36 !important; }
${root} :is(strong,em,a,sup) { color: ${accent} !important; }
${root} :is(a,blockquote,h2) { border-color: ${accent} !important; }`
}

// 旧稿可能有优先级高于暗色样式表的内联 !important。只降低校样副本中的色彩优先级。
function relaxLegacyColors(html: string): string {
  if (!/!\s*important/i.test(html) || typeof document === 'undefined') return html
  const template = document.createElement('template')
  template.innerHTML = html
  for (const element of template.content.querySelectorAll<HTMLElement>('[style]')) {
    const style = element.style
    for (const name of Array.from(style)) {
      if (/^(?:color|background(?:-color)?|border(?:-top|-bottom|-left|-right)?-color)$/.test(name) && style.getPropertyPriority(name)) {
        style.setProperty(name, style.getPropertyValue(name), '')
      }
    }
  }
  return sanitizeHtml(template.innerHTML)
}

export function layoutPreviewDocument(html: string, options: LayoutPreviewOptions = {}): string {
  const bodyBackground = options.dark ? '#191919' : '#fff'
  const clean = sanitizeHtml(html)
  const safeHtml = options.dark ? relaxLegacyColors(clean) : clean
  const proofCss = options.dark ? darkProofCss(options) : ''
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: http: https: moliu-asset:; style-src 'unsafe-inline'; font-src data: https:;"><style>html,body{margin:0;padding:0;background:${bodyBackground}}body{overflow-wrap:anywhere}${WECHAT_BASE_MOCK_CSS}${proofCss}</style></head><body><div id="${MOCK_CONTAINER_ID}">${safeHtml}</div></body></html>`
}

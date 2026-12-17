import { load } from 'cheerio'
import { GOOSE_PALETTE as g } from '../../shared/layout-config.js'
import { gooseIconName, type GooseIcon } from './layout-goose-icons.js'

/**
 * 鹅黄透印。只在当前内置模板启用，保留其它模板的 HTML 字节；不在桌面或文稿中保存特殊字段。
 * 公众号稿的每个属性都要内联，因此直接提供完整而精简的配方，不叠加其它主题的通用重置。
 */
export const GOOSE_CSS = `
.mly-body { box-sizing: border-box; width: 100%; max-width: 430px; margin: 0 auto; padding: 16px clamp(16px, calc(100% - 340px), 20px) 24px; background: ${g.paper}; color: ${g.ink}; letter-spacing: 0; font-size: 16px; line-height: 1.75; overflow-wrap: anywhere; }
.mly-body p { margin: 0 0 12px; font-size: 16px; line-height: 1.75; }
.mly-body h1 { margin: 0 0 12px; font-size: 28px; line-height: 1.286; font-weight: 800; text-wrap: balance; }
.mly-body h2 { margin: 24px 0 8px; font-size: 21px; line-height: 1.381; font-weight: 700; }
.mly-body h3 { margin: 16px 0 8px; font-size: 17px; line-height: 1.471; font-weight: 700; }
.mly-body h4 { margin: 16px 0 4px; font-size: 15px; line-height: 1.533; color: ${g.muted}; }
.mly-body h2 .goose-mark { background: ${g.highlight}; border-radius: 8px; }
.mly-body .mly-secnum { color: ${g.muted}; }
.mly-body .mly-brand-header p, .mly-body .mly-brand-footer p { font-size: 13px; color: ${g.muted}; line-height: 1.54; }
.mly-body .mly-brand-header p { margin: 4px 0 16px; font-weight: 600; letter-spacing: 1px; }
.mly-body .goose-imprint { display: inline-block; width: 16px; height: 8px; margin-right: 8px; border-radius: 8px; background: ${g.mark}; vertical-align: 1px; }
.mly-body .mly-brand-footer { margin-top: 16px; border-top: 1px solid ${g.line}; padding-top: 12px; }
.mly-body .mly-lead p { margin: 0 0 12px; color: ${g.muted}; }
.mly-body .mly-hero { margin: 16px 0; padding: 12px 0; border-top: 1px solid ${g.line}; border-bottom: 1px solid ${g.line}; }
.mly-body .mly-hero p { margin: 0; font-size: 19px; font-weight: 700; line-height: 1.5; }
.mly-body .mly-toc { margin: 12px 0 16px; padding-bottom: 12px; border-bottom: 1px solid ${g.line}; }
.mly-body .mly-toc-title { margin: 0 0 4px; font-size: 14px; line-height: 1.5; font-weight: 700; }
.mly-body .mly-toc-item { display: inline-block; margin: 0 12px 0 0; color: ${g.muted}; font-size: 13px; line-height: 1.7; }
.mly-body .mly-callout { border-radius: 12px; margin: 12px 0; padding: 12px; background: ${g.neutral}; }
.mly-body .mly-callout-key { border-radius: 16px; background: ${g.highlight}; }
.mly-body .mly-callout-key + .mly-callout-key { background: ${g.neutral}; }
.mly-body .mly-callout-warn { background: ${g.paper}; border: 1px solid ${g.line}; }
.mly-body .mly-callout p { margin: 0 0 8px; line-height: 1.625; }
.mly-body .mly-callout p:last-child { margin: 0; }
.mly-body .mly-callout .mly-callout-tag { display: table; table-layout: fixed; width: 100%; margin: 0 0 4px; text-indent: 0; font-weight: 700; font-size: 16px; line-height: 1.5; background: transparent; color: ${g.ink}; }
.mly-body .mly-callout-key .mly-callout-tag { font-size: 17px; }
.mly-body .goose-tag-title { display: table-cell; vertical-align: top; }
.mly-body .goose-tag-icon { display: table-cell; width: 32px; text-align: right; vertical-align: top; }
.mly-body blockquote { color: ${g.muted}; margin: 12px 0; padding: 8px 12px; background: ${g.neutral}; border-radius: 12px; }
.mly-body blockquote p { margin: 0 0 8px; }
.mly-body blockquote p:last-child { margin: 0; }
.mly-body .goose-day { margin: 12px 0 4px; }
.mly-body .goose-day + blockquote { margin: 0 0 12px; background: transparent; padding: 0 0 12px; border-bottom: 1px solid ${g.line}; border-radius: 0; color: ${g.ink}; }
.mly-body .goose-day + blockquote p { font-size: 15px; line-height: 1.65; }
.mly-body .goose-day + blockquote strong { color: ${g.muted}; font-size: 13px; font-variant-numeric: tabular-nums; }
.mly-body .mly-divider { margin: 16px 0; color: ${g.muted}; line-height: 1.2; letter-spacing: 4px; text-align: center; }
.mly-body ul, .mly-body ol { margin: 0 0 12px; padding-left: 24px; }
.mly-body li { margin: 4px 0; }
.mly-body li ul, .mly-body li ol { margin-bottom: 4px; }
.mly-body .goose-checklist { list-style: none; padding: 0; font-variant-emoji: text; }
.mly-body .mly-image-block { display: block; margin: 12px 0; }
.mly-body .mly-image-block img { display: block; margin: 0 auto; max-width: 100%; height: auto; border-radius: 16px; }
.mly-body .goose-frame img { box-sizing: border-box; padding: 4px; border: 1px solid ${g.line}; }
.mly-body .mly-image-caption, .mly-body figcaption { display: block; margin-top: 8px; text-align: left; font-size: 13px; color: ${g.muted}; line-height: 1.54; }
.mly-body code { background: ${g.neutral}; padding: 0 4px; font-size: 14px; border-radius: 8px; }
.mly-body .goose-code { margin: 12px 0; padding: 12px; background: ${g.neutral}; border-radius: 12px; font-family: monospace; }
.mly-body .goose-code p { margin: 0; font-size: 13px; line-height: 1.54; }
.mly-body .goose-code .goose-code-lang { color: ${g.muted}; margin-bottom: 4px; }
.mly-body .hljs-keyword, .mly-body .hljs-title, .mly-body .hljs-attr { font-weight: 700; }
.mly-body .hljs-comment, .mly-body .hljs-quote { color: ${g.muted}; font-style: italic; }
.mly-body table { border-spacing: 0; width: 100%; margin: 12px 0; font-size: 14px; line-height: 1.5; table-layout: fixed; }
.mly-body th, .mly-body td { padding: 8px; text-align: left; vertical-align: top; border-bottom: 1px solid ${g.line}; }
.mly-body th { background: ${g.neutral}; color: ${g.ink}; }
.mly-body th:first-child { border-top-left-radius: 8px; }
.mly-body th:last-child { border-top-right-radius: 8px; }
.mly-body td.mly-num { text-align: right; font-variant-numeric: tabular-nums; }
.mly-body .goose-bar { display: block; background: ${g.neutral}; margin-top: 4px; border-radius: 8px; }
.mly-body .goose-bar span { display: block; height: 8px; background: ${g.mark}; border-radius: 8px; }
.mly-body a { color: ${g.ink}; text-decoration: underline; }
.mly-body del, .mly-body s, .mly-body sup { color: ${g.muted}; }
.mly-body .mly-refs { margin-top: 16px; padding-top: 12px; border-top: 1px solid ${g.line}; }
.mly-body .mly-refs h3 { margin: 0 0 4px; font-size: 15px; }
.mly-body .mly-refs p { color: ${g.muted}; margin: 0 0 4px; font-size: 13px; line-height: 1.54; word-break: break-all; }
`

function icon(kind: GooseIcon): string {
  const size = kind === 'key' ? 24 : 20
  const date = kind === 'today' || kind === 'yesterday'
  const alignment = date ? 'vertical-align:middle;margin-right:8px' : 'vertical-align:top'
  return `<img alt="" src="moliu-asset://assets/${gooseIconName(kind)}" style="width:${size}px;max-width:${size}px;height:auto;${alignment}">`
}

/**
 * 只处理已由 markdown-it 生成的语义结构，不给用户原文加 HTML，不把装饰图写成文章配图。
 * 删除图标后仍有标题，删去横条后仍有百分比。图标与标题同一行，正文不占角标列。
 */
export function decorateGooseBody(html: string): string {
  const $ = load(html, {}, false)
  for (const kind of ['key', 'tip', 'warn', 'ok', 'note'] as const) {
    $('.mly-callout-' + kind).each((_, el) => {
      const tag = $(el).children('.mly-callout-tag').first()
      const first = tag.next('p')
      const title = first.children('strong')
      // 仅将独立一段的纯粗体提升为标题；保留普通正文、链接和混排的完整顺序。
      if (title.length === 1 && first.contents().length === 1 && !title.children().length && first.next().length) {
        tag.text(title.text())
        first.remove()
      }
      tag.wrapInner('<span class="goose-tag-title"></span>')
      tag.append(`<span class="goose-tag-icon">${icon(kind)}</span>`)
    })
  }
  $('h2 strong').filter((_, el) => /^.{2,5}$/u.test($(el).text().trim())).addClass('goose-mark')
  $('h3').each((_, el) => {
    const heading = $(el)
    const original = heading.clone()
    original.find('.mly-secnum').remove()
    const day = /^(昨天|今天)(?:$|[：:·\s])/.exec(original.text().trim())
    if (day && heading.next('blockquote').length) {
      heading.addClass('goose-day').prepend(icon(day[1] === '昨天' ? 'yesterday' : 'today'))
    }
  })
  $('ul').each((_, el) => {
    const list = $(el)
    const items = list.children('li').toArray()
    if (!items.length || !items.every(item => /^[☑☐]/.test($(item).text().trim()))) return
    list.addClass('goose-checklist')
    // Emoji fonts may render ☑ as a bright blue pictogram despite VS15.
    // Change only the initial checklist marker; preserve nested lists, links and prose.
    for (const item of items) {
      const first = $(item).contents().filter((_, node) => node.type !== 'text' || Boolean(node.data.trim())).first()[0]
      if (first?.type === 'text') {
        first.data = first.data.replace(/^(\s*)☑[\uFE0E\uFE0F]?/, '$1✓').replace(/^(\s*)☐[\uFE0E\uFE0F]?/, '$1□')
      }
    }
  })
  $('table').each((_, el) => {
    const table = $(el)
    if (table.find('thead th').length > 3) return
    table.find('tbody tr td:last-child').each((_, cell) => {
      const value = $(cell).text().trim()
      if (!/^\d{1,3}(?:\.\d+)?%$/.test(value) || parseFloat(value) > 100) return
      $(cell).append(`<span class="goose-bar"><span style="width:${value}"></span></span>`)
    })
  })
  return $.html()
}

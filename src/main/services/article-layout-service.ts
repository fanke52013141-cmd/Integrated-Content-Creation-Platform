import MarkdownIt, { type Token } from 'markdown-it'
import { paragraphAnchor } from './layout-semantics.js'
import { resolveLayoutAnnotations } from '../../shared/layout-annotations.js'
import juice from 'juice'
import hljs from 'highlight.js/lib/core'
import javascript from 'highlight.js/lib/languages/javascript'
import typescript from 'highlight.js/lib/languages/typescript'
import python from 'highlight.js/lib/languages/python'
import java from 'highlight.js/lib/languages/java'
import json from 'highlight.js/lib/languages/json'
import bash from 'highlight.js/lib/languages/bash'
import cssLang from 'highlight.js/lib/languages/css'
import xml from 'highlight.js/lib/languages/xml'
import sql from 'highlight.js/lib/languages/sql'
import yaml from 'highlight.js/lib/languages/yaml'
import markdownLang from 'highlight.js/lib/languages/markdown'
import type { LayoutPreviewSampleInput, LayoutStyleConfig, CreateArticleLayoutInput, LayoutPlatform, LayoutPlan, LayoutPlanInsertion, LayoutPreviewResult, LayoutStructureSnapshot } from '../../shared/contracts.js'
import type { AppDatabase } from '../database.js'
import { articleBlocks } from '../../shared/visual-studio.js'
import { STANDARD_LAYOUT_SAMPLE } from '../../shared/layout-component-registry.js'
import { LAYOUT_ENGINE, LEMON_PALETTE, normalizeStyleConfig, resolveLayoutSectionOrder } from '../../shared/layout-config.js'
import { WECHAT_LAYOUT_SAMPLE_IMAGES, WECHAT_LAYOUT_SAMPLE_MARKDOWN } from './wechat-layout-samples.js'
import { buildLayoutThemeCss, DEFAULT_LAYOUT_THEME_ID, listLayoutThemes } from './layout-themes.js'
import { validateWechatLayout } from './layout-validator.js'
import { decorateDivider, injectSectionNumbers, injectToc, installLayoutComponents, stripCustomTags } from './layout-components.js'
import { parseLayoutStructure, snapshotLayoutStructure } from './layout-structure.js'
import { renderXiaohongshuLayout } from './layout-xiaohongshu.js'
import { annotateWideTables, markNumericCells } from './layout-table.js'
import { decorateGooseBody } from './layout-goose.js'

hljs.registerLanguage('javascript', javascript)
hljs.registerLanguage('typescript', typescript)
hljs.registerLanguage('python', python)
hljs.registerLanguage('java', java)
hljs.registerLanguage('json', json)
hljs.registerLanguage('bash', bash)
hljs.registerLanguage('shell', bash)
hljs.registerLanguage('css', cssLang)
hljs.registerLanguage('xml', xml)
hljs.registerLanguage('html', xml)
hljs.registerLanguage('sql', sql)
hljs.registerLanguage('yaml', yaml)
hljs.registerLanguage('markdown', markdownLang)

/**
 * 把源码里的行首空格转为全角空格，避免 HTML 源码缩进被原样渲染。
 *
 * 为什么需要：代码块不用 white-space:pre（会渲染出大段空白），
 * 缩进只能靠字符本身承载，而普通空格在 HTML 源码里会被忽略/折叠——
 * 微信编辑器还会把连续普通空格合并成一个，缩进直接丢失。
 * 全角空格（U+3000）不属于可折叠空白，能存活到读者手机上。
 * 高亮路径（hljs 输出）与非高亮路径都必须过这里：hljs 的 .value
 * 只保留语义标签，行首缩进仍是普通空格，不转换就会塌陷。
 */
function toFullWidthIndent(line: string): string {
  return line.replace(/^( +)/, (_m, spaces: string) => '　'.repeat(spaces.length))
}

const md = new MarkdownIt({
  html: false,
  linkify: true,
  breaks: false,
  highlight: (code: string, lang: string): string => highlightToWechat(code, lang)
})

/** 高亮或转义代码内容（不含外层容器） */
function highlightToWechat(code: string, lang: string | undefined): string {
  if (lang && hljs.getLanguage(lang)) {
    try {
      return hljs.highlight(code, { language: lang, ignoreIllegals: true }).value
    } catch {
      // 高亮失败回退到纯转义
    }
  }
  return md.utils.escapeHtml(code).split('\n').map(toFullWidthIndent).join('\n')
}

// markdown-it 默认用 <pre><code> 包裹代码块，但 <pre> 不在微信标签白名单内，
// 发出去会整块散架（连同内部的 section 一起被丢弃）。
// 因此接管 fence 渲染，直接输出 section 结构，不经过 <pre>。
md.renderer.rules.fence = (tokens, idx, _options, env) => {
  // 围栏代码用行内样式输出，不能只替换主题 CSS；其他主题保持原样。
  const light = env?.themeId === 'lemon-lab'
  const token = tokens[idx]
  const lang = token.info?.trim().split(/\s+/)[0]
  const body = highlightToWechat(token.content, lang)
  if (env?.themeId === 'goose-paper') {
    const caption = lang && !/^(text|plaintext)$/i.test(lang) ? `<p class="goose-code-lang">${escapeHtml(lang)}</p>` : ''
    const rows = body.split('\n')
    if (rows.length > 1 && !rows.at(-1)) rows.pop()
    return `<section class="goose-code">${caption}${rows.map(line => `<p>${toFullWidthIndent(line) || '<br>'}</p>`).join('')}</section>`
  }
  const bodyHtml = body
    .split('\n')
    .map((line) => `<p style="margin:0;font-family:'SF Mono',Consolas,Monaco,monospace;font-size:13px;line-height:1.6;color:${light ? LEMON_PALETTE.body : '#e2e8f0'};">${toFullWidthIndent(line) || ' '}</p>`)
    .join('')
  return `<section style="margin:0 0 20px;border-radius:${light ? 19 : 8}px;overflow:hidden;background:${light ? LEMON_PALETTE.grey : '#1e293b'};">`
    + `<section style="padding:9px 14px;background:${light ? LEMON_PALETTE.mist : '#0f172a'};font-size:12px;color:${light ? LEMON_PALETTE.ink : '#64748b'};font-family:Consolas,Monaco,monospace;">`
    + (lang ? escapeHtml(lang) : '')
    + '</section>'
    + `<section style="padding:11px 14px;">${bodyHtml}</section>`
    + '</section>'
}
md.renderer.rules.code_block = md.renderer.rules.fence
md.renderer.rules.image = (tokens, index, options, _env, renderer): string => {
  const token = tokens[index]
  token.attrSet('alt', renderer.renderInlineAsText(token.children ?? [], options, _env))
  const image = `<img${renderer.renderAttrs(token)}${options.xhtmlOut ? ' />' : '>'}`
  const caption = String(token.attrGet('title') ?? '').trim() || String(token.attrGet('alt') ?? '').trim()
  const frame = token.meta?.gooseFrame ? ' goose-frame' : ''
  return `<span class="mly-image-block${frame}">${image}${caption ? `<span class="mly-image-caption">${escapeHtml(caption)}</span>` : ''}</span>`
}

installLayoutComponents(md)

// 细框是可选样式，不是图注。只操作本次解析的图片 token，确保纯文、结构索引与 HTML 使用一致的原图注。
md.core.ruler.after('inline', 'goose_image_frame', state => {
  if (state.env?.themeId !== 'goose-paper') return
  for (const token of state.tokens) {
    for (const image of token.children ?? []) {
      if (image.type !== 'image' || image.attrGet('title') !== '细框') continue
      image.meta = { ...image.meta, gooseFrame: true }
      image.attrs = image.attrs?.filter(([name]) => name !== 'title') ?? null
    }
  }
})

export class ArticleLayoutService {
  constructor(private readonly database: AppDatabase) {}

  /** 账号绑定、单篇覆盖和默认样式只在这里决议一次。显式空 CSS / 空配置不能偷偷继承账号设置。 */
  private presentation(input: Omit<CreateArticleLayoutInput, 'articleId'>, accountId?: string) {
    if (input.themeId && input.themeId !== 'custom' && !listLayoutThemes().some(theme => theme.id === input.themeId)) throw new Error('排版主题不存在')
    const binding = accountId ? this.database.getAccountLayoutDefault(accountId, input.platform) : null
    const useDefault = input.themeId === undefined && input.styleConfig === undefined && input.customCss === undefined
    if (input.expectedLayoutVersionId !== undefined && (binding?.id ?? null) !== input.expectedLayoutVersionId) {
      throw new Error('账号版式已更新，请重新加载文章后再排版')
    }
    const styleConfig = input.styleConfig ?? binding?.styleConfig
    return {
      themeId: input.themeId ?? binding?.themeId,
      customCss: input.customCss ?? binding?.customCss,
      styleConfig,
      renderStyle: input.platform === 'wechat' ? normalizeStyleConfig(styleConfig) : styleConfig,
      layoutVersionId: useDefault ? binding?.id : undefined
    }
  }

  /** 写作页和配图页可预览未保存的正文，不生成排版记录。 */
  previewMarkdown(input: { articleId?: string; markdown: string; platform: LayoutPlatform; themeId?: string }) {
    const accountId = input.articleId ? this.database.getArticle(input.articleId)?.accountId : undefined
    const config = this.presentation(input, accountId)
    const rendered = renderLayoutMarkdown(input.markdown, input.platform, config.themeId, config.customCss, config.renderStyle)
    const checks = input.platform === 'wechat' ? validateWechatLayout(rendered) : []
    return { ...rendered, violations: [...(rendered.violations ?? []), ...checks] }
  }

  private renderArticle(input: CreateArticleLayoutInput, save: boolean) {
    const article = this.database.getArticle(input.articleId)
    if (!article) throw new Error('文章不存在')
    if (input.expectedArticleVersionId && input.expectedArticleVersionId !== article.currentVersionId) {
      throw new Error('正文已有新版本，请重新加载文章后再排版')
    }
    if (save) this.database.workflow.assertSaved(input.articleId)
    const config = this.presentation(input, article.accountId)
    const rendered = renderLayoutMarkdown(prepareLayoutMarkdown(article, input.platform, input.plan), input.platform,
      config.themeId, config.customCss, config.renderStyle, save ? article.currentVersionId : undefined)
    return { article, config, rendered }
  }

  previewArticle(input: CreateArticleLayoutInput) {
    return this.renderArticle(input, false).rendered
  }

  previewSample(input: LayoutPreviewSampleInput) {
    const markdown = input.sampleId ? WECHAT_LAYOUT_SAMPLE_MARKDOWN[input.sampleId] : STANDARD_LAYOUT_SAMPLE
    const rendered = renderLayoutMarkdown(markdown, input.platform, input.themeId, input.customCss, input.platform === 'wechat' ? normalizeStyleConfig(input.styleConfig) : input.styleConfig)
    const sampleImage = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGN4/eErAAWaAtFiNrgxAAAAAElFTkSuQmCC'
    const fixtureImage = input.sampleId && WECHAT_LAYOUT_SAMPLE_IMAGES[input.sampleId]
    const html = rendered.html.replaceAll(
      'src="https://sample.invalid/layout-preview.png"',
      fixtureImage ? `src="${fixtureImage}" width="320" height="84"` : `src="${sampleImage}" width="640" height="168"`
    )
    return { ...rendered, html }
  }

  create(input: CreateArticleLayoutInput) {
    const { article, config, rendered } = this.renderArticle(input, true)
    const { customCss, styleConfig, layoutVersionId } = config
    const { structure, violations = [], ...output } = rendered
    const checks = input.platform === 'wechat' ? validateWechatLayout(output) : []
    const saved = this.database.saveArticleLayout({
      articleId: article.id,
      articleVersionId: article.currentVersionId,
      articleStatusSnapshot: article.status,
      platform: input.platform,
      layoutVersionId,
      layoutConfigSnapshot: {
        themeId: output.themeId, ...(customCss ? { customCss } : {}), ...(styleConfig ? { styleConfig } : {}),
        ...(input.plan ? { plan: input.plan } : {}), ...(structure ? { structure } : {})
      },
      renderEngineVersion: LAYOUT_ENGINE,
      ...output
    })
    return { ...saved, violations: [...violations, ...checks] }
  }
}

/** Markdown → 只读结构树 → 平台正文与纯文 → 主题 CSS → juice 全内联。 */
export function renderLayoutMarkdown(
  markdown: string,
  platform: LayoutPlatform,
  themeId?: string,
  customCss?: string,
  styleConfig: LayoutStyleConfig = {},
  articleVersionId?: string
): LayoutPreviewResult & { structure?: LayoutStructureSnapshot } {
  const resolvedThemeId = themeId || DEFAULT_LAYOUT_THEME_ID
  const goose = resolvedThemeId === 'goose-paper' && platform !== 'xiaohongshu'
  const doc = parseLayoutStructure(markdown, md, goose ? resolvedThemeId : undefined)
  const { title, plainText: plainBody } = doc
  const sourceWarnings = doc.warnings.length ? { violations: doc.warnings } : {}
  const refs: Array<{ text: string; href: string }> = []
  let bodyHtml = platform === 'wechat' ? renderWechatMarkdown(doc.tokens, refs, resolvedThemeId) : md.renderer.render(doc.tokens, md.options, { themeId: resolvedThemeId })
  // 指令有各自的 token；编号先于目录，顺序互换也不会删掉目录位置或用户原文。
  if (doc.tokens.some(token => token.type === 'layout_secnum')) bodyHtml = injectSectionNumbers(bodyHtml)
  bodyHtml = injectToc(bodyHtml, goose)
  if (platform === 'xiaohongshu') {
    return { ...renderXiaohongshuLayout(title, bodyHtml, plainBody, resolvedThemeId), ...sourceWarnings }
  }
  if (platform === 'wechat') bodyHtml = stripCustomTags(decorateDivider(bodyHtml))

  const showTitle = platform === 'web' || styleConfig.showTitleInBody === true
  const brandHeader = normalizeBrandText(styleConfig.brandHeaderText)
  const brandFooter = normalizeBrandText(styleConfig.brandFooterText)
  const sectionOrder = resolveLayoutSectionOrder(styleConfig.sectionOrder)
  const textSections = { brandHeader, title: showTitle ? title : '', body: plainBody, references: '', brandFooter }
  const plainText = sectionOrder.map(section => textSections[section]).filter(Boolean).join('\n\n')
  const css = buildLayoutThemeCss(resolvedThemeId, styleConfig, customCss)

  const refsSection = refs.length
    ? `<section class="mly-refs"><h3>参考链接</h3>${refs.map((ref, index) => `<p>[${index + 1}] ${escapeHtml(ref.text)}：${escapeHtml(ref.href)}</p>`).join('')}</section>`
    : ''

  // 数值列标记必须在 juice 之前完成：class 是 juice 解析 CSS 选择器的依据，
  // 等内联完再标记就找不到对应样式了（样式不会凭空出现）。
  // 宽表格提示是纯文本段落，放在 juice 之后即可。
  const numericBody = platform === 'wechat' ? markNumericCells(bodyHtml) : bodyHtml
  const bodyForInline = goose ? decorateGooseBody(numericBody) : numericBody

  // 公众号后台已有独立标题字段，正文默认不重复输出一级标题；网页导出仍保留完整文章标题。
  const titleMarkup = showTitle ? `<h1 class="mly-title">${escapeHtml(title)}</h1>` : ''
  const imprint = goose ? '<span class="goose-imprint"></span>' : ''
  const brandHeaderMarkup = brandHeader ? `<section class="mly-brand-header"><p>${imprint}${escapeHtml(brandHeader).replace(/\n/g, '<br>')}</p></section>` : ''
  const brandFooterMarkup = brandFooter ? `<section class="mly-brand-footer"><p>${escapeHtml(brandFooter).replace(/\n/g, '<br>')}</p></section>` : ''
  const sections = { brandHeader: brandHeaderMarkup, title: titleMarkup, body: bodyForInline, references: refsSection, brandFooter: brandFooterMarkup }
  const composed = `<style>${css}</style><article class="mly-body">${sectionOrder.map(section => sections[section]).join('')}</article>`
  const inlined = juice(composed, { inlinePseudoElements: false }).replace(/<style[\s\S]*?<\/style>/g, '')
  return {
    title, html: finalizeWechatHtml(inlined, platform), plainText, themeId: resolvedThemeId, ...sourceWarnings,
    ...(platform === 'wechat' && articleVersionId ? { structure: snapshotLayoutStructure(doc, articleVersionId, markdown) } : {})
  }
}

/**
 * 微信兼容性后处理。样式已由 juice 内联完成，这里处理微信的两条硬规则：
 *
 * 1. 移除非内联属性：class / id 会被微信强制剔除，留着无用还让 HTML 体积膨胀。
 * 2. 文字必须被 <span leaf=""> 包裹：这是微信正文的渲染依赖，
 *    未包裹的文字节点在部分客户端会丢失继承样式。
 *
 * 小红书 / web 平台不做这两件事——只有微信有这个约束。
 */
function finalizeWechatHtml(html: string, platform: LayoutPlatform): string {
  if (platform !== 'wechat') return html

  // 数值列标记已在 juice 之前完成（见 renderLayoutMarkdown），
  // 这里只需处理纯文本类的宽表格提示。
  const withTableHints = annotateWideTables(html)

  const withoutAttrs = withTableHints
    // 剥掉 class 与 id。样式已内联，属性本身在微信侧必被过滤
    .replace(/\s+class="[^"]*"/gi, '')
    .replace(/\s+id="[^"]*"/gi, '')
    // 图片补自适应。微信会强制 width:100%，小图会被拉伸变形，
    // 显式声明 max-width + height:auto 让浏览器/微信按原比例显示
    .replace(/<img(?![^>]*\bstyle=)/gi, '<img style="max-width:100%;height:auto;"')

  return wrapTextNodes(withoutAttrs)
}

/**
 * 把纯文字节点用 <span leaf=""> 包裹。
 *
 * 用 [^<]+ 而非 .+?：后者会跨越 `</p><p>` 这类边界，把多个标签的内容
 * 混进同一个 span，破坏组件结构（如把「· · ·」和下一段文字包在一起）。
 */
function wrapTextNodes(html: string): string {
  return html.replace(
    />([^<]+)</g,
    (whole, text: string) => {
      // 纯空白无需包裹
      if (!text.trim()) return whole
      return `><span leaf="">${text}</span><`
    }
  )
}

/** 使用 Markdown token 定位标题，避免把代码围栏里的 `#` 文本误判为文章标题。 */
export function extractArticleTitle(markdown: string): { title: string; body: string } {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  const tokens = md.parse(markdown, {})
  const headingIndex = tokens.findIndex((token) => token.type === 'heading_open' && token.tag === 'h1' && token.level === 0)
  if (headingIndex < 0) return { title: '未命名文章', body: markdown }

  const heading = tokens[headingIndex]
  const inline = tokens[headingIndex + 1]
  const title = md.renderer.renderInlineAsText(inline?.children ?? [], md.options, {}).trim() || '未命名文章'
  const [start, end] = heading.map ?? []
  if (start === undefined || end === undefined) return { title, body: markdown }
  lines.splice(start, end - start)
  return { title, body: lines.join('\n').trim() }
}

/**
 * 把排版方案应用到成稿 Markdown（仅用于渲染输入，不改动文章源稿）：
 * - 配图插入点按「正文段落」锚点插入 `![](moliu-asset://…)`；
 * - 导读作为引用块置于文首、结尾互动语作为普通段落置于文末（PRD：轻编排不触碰正文）。
 *
 * 锚点以顶层块计（与配图工作台 articleBlocks 同一划分）。标题行原样保留在产物开头，
 * 后续 renderLayoutMarkdown 会再次提取标题，不受本函数影响。
 */
function prepareLayoutMarkdown(article: { rawMarkdown: string; currentVersionId: string }, platform: LayoutPlatform, plan?: LayoutPlan): string {
  if (platform === 'xiaohongshu' && plan) throw new Error('小红书不使用排版方案，请移除方案后重新生成')
  const annotations = plan?.annotations
  if (annotations?.items.length || annotations?.ignoredStartLines?.length) {
    if (platform !== 'wechat') throw new Error('逐段标注仅支持公众号排版')
    if (annotations.articleVersionId !== article.currentVersionId) throw new Error('正文已有新版本，请重新确认段落标注')
  }
  return applyLayoutPlan(article.rawMarkdown, plan)
}

export function applyLayoutPlan(markdown: string, plan?: LayoutPlan): string {
  if (!plan || (!plan.insertions.length && !plan.leadIn && !plan.closing && !plan.annotations?.items.length)) return markdown
  const source = markdown.replace(/\r\n?/g, '\n')
  const lastTitleLine = md.parse(source, {}).find(token => token.type === 'heading_open' && token.tag === 'h1' && token.level === 0)?.map?.[1]
  const lines = source.split('\n')
  const bodyOffset = lastTitleLine === undefined ? 0 : Math.min(source.length, lines.slice(0, lastTitleLine).join('\n').length + 1)
  const body = source.slice(bodyOffset)
  const blocks = articleBlocks(body)

  const imageMarkdown = (insertion: LayoutPlanInsertion): string =>
    `![${insertion.alt.replace(/[[\]\n]/g, '') || '配图'}](moliu-asset://assets/${insertion.assetFileName})`

  type Pending = { offset: number; text: string; order?: number }
  const pending: Pending[] = []
  for (const insertion of plan.insertions) {
    let offset: number
    let text: string
    if (insertion.anchor === 'leading') {
      // 文首插入：内容自带尾部分隔，避免把第一段吞进图片/引用段落
      offset = blocks[0]?.start ?? 0
      text = `${imageMarkdown(insertion)}\n\n`
    } else if (insertion.anchor === 'before-ending') {
      offset = blocks.at(-1)?.end ?? 0
      text = `\n\n${imageMarkdown(insertion)}`
    } else {
      const index = (insertion.paragraph ?? 1) - 1
      if (!blocks[index]) throw new Error(`第 ${index + 1} 段已不存在，请重新确认配图位置`)
      offset = blocks[index].end
      text = `\n\n${imageMarkdown(insertion)}`
    }
    pending.push({ offset, text })
  }
  if (plan.leadIn) pending.push({ offset: blocks[0]?.start ?? 0, text: `> ${plan.leadIn.replace(/\n/g, '\n> ')}\n\n` })
  if (plan.closing) pending.push({ offset: blocks.at(-1)?.end ?? 0, text: `\n\n${plan.closing}` })

  const writes = pending.map(write => ({ ...write, offset: write.offset + bodyOffset }))
  if (writes.length && !body && lastTitleLine !== undefined) writes[0].text = `\n\n${writes[0].text}`
  for (const { start, end, kind, startLine, anchor } of resolveLayoutAnnotations(source, plan.annotations?.items ?? [])) {
    if (anchor !== undefined && anchor !== paragraphAnchor(plan.annotations!.articleVersionId, startLine, source.slice(start, end))) {
      throw new Error('段落位置或原文已变化，请重新获取段落标注')
    }
    writes.push({ offset: start, order: 1, text: `::: ${kind}\n` })
    writes.push({ offset: end, order: -1, text: '\n:::' })
  }
  // 同一偏移先关闭前段组件，再插入配图，最后开启后段组件。所有锚点均来自原文。
  writes.sort((left, right) => left.offset - right.offset || (left.order ?? 0) - (right.order ?? 0))
  let composed = ''
  let cursor = 0
  for (const item of writes) {
    composed += source.slice(cursor, item.offset) + item.text
    cursor = item.offset
  }
  return (composed + source.slice(cursor)).trimEnd()
}

/** 在 token 层移除外链锚点并追加脚注，保留链接内部的加粗、代码等 Markdown 结构。 */
function renderWechatMarkdown(tokens: Token[], refs: Array<{ text: string; href: string }>, themeId: string): string {
  for (const block of tokens) {
    if (block.type !== 'inline' || !block.children) continue
    const children = block.children
    for (let index = 0; index < children.length; index += 1) {
      const open = children[index]
      if (open.type !== 'link_open') continue
      const href = String(open.attrGet('href') ?? '')
      if (!href || href.startsWith('#')) continue
      const closeIndex = children.findIndex((token, candidate) => candidate > index && token.type === 'link_close')
      if (closeIndex < 0) continue
      const inner = children.slice(index + 1, closeIndex)
      const text = inner.map((token) => token.type === 'image'
        ? md.renderer.renderInlineAsText(token.children ?? [], md.options, {})
        : token.type === 'text' || token.type === 'code_inline'
          ? token.content
          : '').join('').trim() || href
      refs.push({ text, href })
      open.type = 'html_inline'
      open.tag = ''
      open.nesting = 0
      open.content = ''
      const close = children[closeIndex]
      close.type = 'html_inline'
      close.tag = ''
      close.nesting = 0
      close.content = `<sup>[${refs.length}]</sup>`
      index = closeIndex
    }
  }
  return md.renderer.render(tokens, md.options, { themeId })
}

function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#039;')
}

function normalizeBrandText(value?: string): string {
  return value?.replace(/\r\n?/g, '\n').trim() ?? ''
}

export { listLayoutThemes }

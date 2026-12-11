import { createHash } from 'node:crypto'
import * as cheerio from 'cheerio'
import type { Material } from '../../shared/contracts.js'
import { resolveExternalUrl } from '../../shared/domain.js'
import type { AppDatabase } from '../database.js'
import { safeExternalFetch, isBlockedHostname } from './safe-external-fetch.js'
export { isBlockedHostname, isPrivateOrReservedIp } from './safe-external-fetch.js'

const MAX_HTML_BYTES = 5 * 1024 * 1024
const MAX_TEXT_CHARS = 200_000

export function extractArticleFromHtml(html: string, fallbackUrl: string): { title: string; content: string; siteName: string } {
  const $ = cheerio.load(html)
  $('script, style, noscript, iframe, svg, canvas, form, nav, footer, aside, button').remove()

  const title = (
    $('meta[property="og:title"]').attr('content')
    || $('h1').first().text()
    || $('title').first().text()
    || new URL(fallbackUrl).hostname
  ).replace(/\s+/g, ' ').trim().slice(0, 200)

  const siteName = (
    $('meta[property="og:site_name"]').attr('content')
    || new URL(fallbackUrl).hostname.replace(/^www\./, '')
  ).trim().slice(0, 100)

  // 优先命中常见文章主体容器（含微信公众号 #js_content）
  const container = $('#js_content').length
    ? $('#js_content').first()
    : $('article').length
      ? $('article').first()
      : $('main, [role="main"]').length
        ? $('main, [role="main"]').first()
        : $('body')

  const blocks: string[] = []
  container.find('h1, h2, h3, h4, p, li, blockquote').each((_idx, el) => {
    const text = $(el).text().replace(/\s+/g, ' ').trim()
    if (text.length >= 2) blocks.push(text)
  })
  const rawContent = blocks.length
    ? blocks.join('\n\n')
    : container.text().replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
  const content = rawContent.slice(0, MAX_TEXT_CHARS).trim()
  return { title, content, siteName }
}

/**
 * 网页链接抓正文入素材库：服务外部 Deep Research / 深度参考文章导入。
 * 全文存进 workflow 文档存储，供框架与写作阶段按片段溯源消费。
 */
export class UrlMaterialService {
  constructor(
    private readonly database: AppDatabase,
    private readonly fetcher?: typeof fetch,
    private readonly resolveDns?: (host: string) => Promise<string[]>
  ) {}

  async importFromUrl(input: { url: string; relatedTopicId?: string }): Promise<Material> {
    const parsed = resolveExternalUrl(input.url)
    if (!parsed) throw new Error('请输入有效的 http 或 https 网页链接')
    if (isBlockedHostname(parsed.hostname)) throw new Error('出于安全限制，不允许抓取本机或内网地址')

    const { bytes } = await safeExternalFetch(parsed.toString(), MAX_HTML_BYTES, { fetcher: this.fetcher, resolveDns: this.resolveDns })

    const html = new TextDecoder('utf-8', { fatal: false }).decode(bytes)
    const { title, content, siteName } = extractArticleFromHtml(html, parsed.toString())
    if (content.length < 30) {
      throw new Error('未能从该网页提取到足够正文（可能需要登录或由前端脚本动态渲染），建议复制正文手动导入')
    }

    const material = this.database.addManualMaterial({
      title: title || siteName,
      summary: content.slice(0, 2000),
      sourceUrl: parsed.toString(),
      sourceNote: `网页抓取 · ${siteName} · 全文 ${content.length} 字符`,
      relatedTopicId: input.relatedTopicId
    })
    this.database.workflow.saveDocument(
      material.id,
      createHash('sha256').update(content).digest('hex'),
      content
    )
    return material
  }
}

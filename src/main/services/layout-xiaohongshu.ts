import juice from 'juice'
import { buildLayoutThemeCss } from './layout-themes.js'

/**
 * 小红书有两份独立交付物：可直接复制的笔记和可出图的图文。
 * bodyHtml 只接收共用排版管线渲染的安全正文（无一级标题），
 * 不能把含标题和占位符的纯文本回填为 HTML，否则会重复标题并丢掉图片。
 */
export function renderXiaohongshuLayout(title: string, bodyHtml: string, plainBody: string, themeId: string) {
  const heading = title.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  const html = juice(
    `<style>${buildLayoutThemeCss(themeId)}</style><article class="mly-body"><h1 class="mly-title">${heading}</h1>${bodyHtml}</article>`,
    { inlinePseudoElements: false }
  ).replace(/<style[\s\S]*?<\/style>/g, '')
  const body = plainBody.trim().replace(/^· /gm, '　 · ')
  const plainText = [`✨ ${title}`, body].filter(Boolean).join('\n\n')
  return { title, html, plainText, themeId }
}

/** 图文发布包已有标题字段，仅移除本服务加在可复制笔记开头的精确标题。 */
export function xiaohongshuPackageBody(title: string, plainText: string): string {
  const heading = `✨ ${title}`
  if (plainText === heading) return ''
  return plainText.startsWith(heading + '\n\n') ? plainText.slice(heading.length + 2) : plainText
}

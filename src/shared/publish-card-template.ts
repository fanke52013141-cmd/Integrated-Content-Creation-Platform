import type { CardPage } from './publish-cards.js'

export const PUBLISH_CARD_WIDTH = 1080
export const PUBLISH_CARD_HEIGHT = 1440

const SAFE_IMAGE_DATA_URL = /^data:image\/(?:png|jpeg);base64,[a-z0-9+/=\s]+$/i

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[character] ?? character)
}

function textHtml(value: string): string {
  return escapeHtml(value.trim()).replace(/\r?\n/g, '<br>')
}

function typeLabel(type: CardPage['type']): string {
  return ({
    cover: '图文笔记',
    point: '核心观点',
    steps: '操作步骤',
    screenshot: '效果示例',
    image: '内容配图'
  })[type]
}

export interface RenderPublishCardOptions {
  stepNumber?: number
}

export function cardStepNumberAt(pages: readonly CardPage[], index: number): number {
  let step = 0
  for (let i = 0; i <= index && i < pages.length; i += 1) {
    if (pages[i].type === 'steps') step += 1
  }
  return Math.max(1, step)
}

/**
 * 编辑器预览和主进程出图共用的卡片模板。调用方仍需负责校验及限制图片字节数。
 */
export function renderPublishCardDocument(page: CardPage, options?: RenderPublishCardOptions): string {
  const imageUrl = page.image && SAFE_IMAGE_DATA_URL.test(page.image) ? page.image : undefined
  const title = page.title.trim() || (page.type === 'cover' ? '把一件事讲清楚' : typeLabel(page.type))
  const body = page.text.trim()
  const imageBlock = imageUrl ? '<figure><img src="' + imageUrl + '" alt="卡片配图"></figure>' : ''
  const stepLabel = String(Math.max(1, Math.floor(options?.stepNumber ?? 1))).padStart(2, '0')
  const stepPrefix = page.type === 'steps' ? '<span class="step-mark">' + stepLabel + '</span>' : ''
  const hasImage = imageUrl ? 'has-image' : ''
  const headingSize = page.type === 'cover' ? 76 : 60
  return [
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>',
    'html,body{margin:0;width:' + PUBLISH_CARD_WIDTH + 'px;height:' + PUBLISH_CARD_HEIGHT + 'px;background:#f7f4ee;color:#18202a;font-family:"Microsoft YaHei","PingFang SC",sans-serif}',
    '*{box-sizing:border-box}main{width:' + PUBLISH_CARD_WIDTH + 'px;height:' + PUBLISH_CARD_HEIGHT + 'px;padding:86px 80px;display:flex;flex-direction:column;overflow:hidden;position:relative;background:linear-gradient(145deg,#fffdf8 0%,#f5f0e6 100%)}',
    'main::after{content:"";position:absolute;right:0;bottom:0;width:250px;height:250px;border-radius:50%;background:#e6d5b6;opacity:.42}',
    '.eyebrow{font-size:27px;font-weight:700;letter-spacing:.15em;color:#a46e2e;position:relative;z-index:1}.step-mark{display:inline-grid;width:64px;height:64px;margin-bottom:34px;border-radius:50%;place-items:center;background:#18202a;color:#fff;font-size:24px;font-weight:700}',
    'h1{margin:42px 0 0;max-width:870px;font-size:' + headingSize + 'px;line-height:1.22;letter-spacing:-.035em;position:relative;z-index:1}p{margin:34px 0 0;max-width:870px;font-size:35px;line-height:1.68;color:#40505e;position:relative;z-index:1}figure{margin:auto 0 0;position:relative;z-index:1;min-height:0}img{display:block;width:100%;max-height:680px;object-fit:contain;object-position:center;border-radius:28px;background:#ebe6dc}',
    'main.has-image h1{font-size:54px}main.has-image p{font-size:30px;line-height:1.55;margin-top:22px}main.has-image figure{margin-top:38px}',
    '</style></head><body><main class="' + hasImage + '"><span class="eyebrow">' + escapeHtml(typeLabel(page.type)) + '</span>',
    stepPrefix,
    '<h1>' + textHtml(title) + '</h1>',
    body ? '<p>' + textHtml(body) + '</p>' : '',
    imageBlock,
    '</main></body></html>'
  ].join('')
}

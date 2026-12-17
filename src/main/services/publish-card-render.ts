import { BrowserWindow, nativeImage } from 'electron'
import { CARD_IMPORT_IMAGE_MAX_BYTES, type CardPage } from '../../shared/publish-cards.js'
import {
  PUBLISH_CARD_HEIGHT,
  PUBLISH_CARD_WIDTH,
  renderPublishCardDocument
} from '../../shared/publish-card-template.js'

export { renderPublishCardDocument } from '../../shared/publish-card-template.js'

export interface RenderedPublishCard {
  fileName: string
  data: Buffer
}

const MAX_IMAGE_BYTES = CARD_IMPORT_IMAGE_MAX_BYTES
const LEGACY_MAX_IMAGE_BYTES = 12 * 1024 * 1024
const LEGACY_WEBP = /^data:image\/webp;base64,([a-z0-9+/=]+)$/i
const IMAGE_DATA_URL = /^data:(image\/(?:png|jpeg));base64,([a-z0-9+/=\s]+)$/i

interface ParsedImage {
  mimeType: 'image/png' | 'image/jpeg'
  data: Buffer
}

export function parseCardImageDataUrl(value: string | undefined, maxBytes = MAX_IMAGE_BYTES): ParsedImage | undefined {
  if (!value) return undefined
  const match = value.match(IMAGE_DATA_URL)
  if (!match) throw new Error('卡片图片只支持 PNG 或 JPG 格式')
  const mimeType = match[1].toLowerCase() as ParsedImage['mimeType']
  if (match[2].length > Math.ceil(maxBytes * 4 / 3) + 8) throw new Error('卡片图片超过 10MB')
  const data = Buffer.from(match[2].replace(/\s/g, ''), 'base64')
  if (!data.length || data.length > maxBytes) throw new Error('卡片图片为空或超过 10MB')
  if (mimeType === 'image/png' && !data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    throw new Error('卡片图片不是有效的 PNG 文件')
  }
  if (mimeType === 'image/jpeg' && !(data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff)) {
    throw new Error('卡片图片不是有效的 JPG 文件')
  }
  return { mimeType, data }
}

function validateAttachedImage(value?: string): ParsedImage | undefined {
  if (!value) return undefined
  const webp = value.match(LEGACY_WEBP)
  if (webp) {
    if (webp[1].length > Math.ceil(LEGACY_MAX_IMAGE_BYTES * 4 / 3) + 8) throw new Error('旧版 WebP 图片超过容量上限')
    const bytes = Buffer.from(webp[1], 'base64')
    if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WEBP') throw new Error('卡片图片不是有效的 WebP 文件')
    return undefined // Older files render via Chromium instead of being passed through.
  }
  const original = parseCardImageDataUrl(value, LEGACY_MAX_IMAGE_BYTES)
  if (original && nativeImage.createFromBuffer(original.data).isEmpty()) throw new Error('卡片图片无法解码，请替换后重试')
  return original
}

async function waitForCardReady(window: BrowserWindow): Promise<void> {
  const script = [
    '(async () => {',
    'const images = [...document.images];',
    "await Promise.all(images.map(image => image.decode().catch(() => { throw new Error('卡片图片无法加载'); })));",
    'await (document.fonts?.ready ?? Promise.resolve());',
    'await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));',
    "const card = document.querySelector('main');",
    "if (!card || card.scrollHeight > card.clientHeight || card.scrollWidth > card.clientWidth) throw new Error('卡片内容超出画布，请缩短文字或拆分为新卡片');",
    '})()'
  ].join('')
  await window.webContents.executeJavaScript(script)
}

async function capturePage(page: CardPage): Promise<Buffer> {
  const window = new BrowserWindow({
    show: false,
    width: PUBLISH_CARD_WIDTH,
    height: PUBLISH_CARD_HEIGHT,
    webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true }
  })
  try {
    await window.loadURL('about:blank')
    const document = renderPublishCardDocument(page)
    await window.webContents.executeJavaScript('(() => { document.open(); document.write(' + JSON.stringify(document) + '); document.close() })()')
    await waitForCardReady(window)
    const captured = await Promise.race([
      window.webContents.capturePage(),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('卡片出图超时')), 15_000))
    ])
    const size = captured.getSize()
    return (size.width === PUBLISH_CARD_WIDTH && size.height === PUBLISH_CARD_HEIGHT
      ? captured
      : captured.resize({ width: PUBLISH_CARD_WIDTH, height: PUBLISH_CARD_HEIGHT })).toPNG()
  } finally {
    window.destroy()
  }
}

/**
 * 生成固定 1080 × 1440 卡片。仅包含外部成品图片的 image 卡不做截图，
 * 保留原始字节，避免已有外部图片因二次压缩而失真。
 */
export async function renderPublishCards(pages: CardPage[]): Promise<RenderedPublishCard[]> {
  if (!pages.length) throw new Error('请至少保留一张卡片')
  const rendered: RenderedPublishCard[] = []
  for (const [index, page] of pages.entries()) {
    const sequence = String(index + 1).padStart(2, '0')
    const validated = validateAttachedImage(page.image)
    const source = page.type === 'image' && !page.title.trim() && !page.text.trim() && validated && validated.data.length <= MAX_IMAGE_BYTES ? validated : undefined
    if (source) {
      rendered.push({
        fileName: sequence + '.' + (source.mimeType === 'image/png' ? 'png' : 'jpg'),
        data: source.data
      })
      continue
    }
    const raster = await capturePage(page)
    if (!raster.length || raster.length > MAX_IMAGE_BYTES) throw new Error('导出的卡片图片为空或超过 10MB，请减少大图或拆分卡片')
    rendered.push({ fileName: sequence + '.png', data: raster })
  }
  return rendered
}

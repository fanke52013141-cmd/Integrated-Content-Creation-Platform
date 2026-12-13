import { BrowserWindow } from 'electron'
import { MOCK_CONTAINER_ID, WECHAT_BASE_MOCK_CSS } from '../../shared/render-measure.js'
import { PUBLISH_CARD_HEIGHT, PUBLISH_CARD_WIDTH } from '../../shared/publish-card-template.js'
import type { PublishCardExportImage } from './publish-card-export.js'

const WIDTH = 375
const MAX_HEIGHT = 30_000
const GUARD_HEIGHT = 12 // 画布下方的临时帧校验区，出图前裁掉
const MAX_PAGES = 20 // 与发布管理的图文包导入上限一致
const FRAME = 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))'
const ROOT = `document.getElementById("${MOCK_CONTAINER_ID}")`

/**
 * 单图和分页图共用同一份已保存的 HTML 快照。先解码所有图片，等字体和布局稳定，
 * 再量尺寸；不能先按空占位截图，也不能把加载失败的图片当作空白静默交付。
 */
async function withImageWindow<T>(
  html: string, pages: boolean, render: (window: BrowserWindow) => Promise<T>
): Promise<T> {
  const width = pages ? PUBLISH_CARD_WIDTH : WIDTH
  const window = new BrowserWindow({
    show: false, frame: false, useContentSize: true, enableLargerThanScreen: true,
    width, height: pages ? PUBLISH_CARD_HEIGHT + GUARD_HEIGHT : 800,
    webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true, backgroundThrottling: false }
  })
  let timeout: ReturnType<typeof setTimeout> | undefined
  const run = async (): Promise<T> => {
    await window.loadURL('about:blank')
    // 某些桌面环境会在创建窗口时将初始高度限制到屏幕工作区。
    if (pages) window.setContentSize(PUBLISH_CARD_WIDTH, PUBLISH_CARD_HEIGHT + GUARD_HEIGHT)
    const doc = `<!doctype html><html><head><meta charset="utf-8">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; img-src data: moliu-asset:; style-src 'unsafe-inline'; font-src data:;">
      <style>
        html,body{margin:0;padding:0;width:${width}px;background:#fff;overflow:hidden}
        body,#${MOCK_CONTAINER_ID}{display:flow-root;overflow-wrap:anywhere}
        *{animation:none!important;transition:none!important;scrollbar-width:none}
        ${WECHAT_BASE_MOCK_CSS}
        ${pages ? PAGE_STYLE : ''}
      </style></head><body>
      <main><div id="${MOCK_CONTAINER_ID}"></div></main>${pages ? '<footer></footer>' : ''}
      </body></html>`
    const failure = await window.webContents.executeJavaScript(`(async () => {
      document.open(); document.write(${JSON.stringify(doc)}); document.close()
      ${ROOT}.innerHTML = ${JSON.stringify(html)}
      const images = Array.from(document.images)
      if (images.some(img => !/^(data:image[/]|moliu-asset:)/i.test(img.src))) return '存在外链图片，请改用本地素材后重新导出'
      const decoded = await Promise.all(images.map(async img => {
        img.loading = 'eager'
        try { await img.decode(); return img.naturalWidth > 0 && img.naturalHeight > 0 }
        catch { return false }
      }))
      const broken = decoded.indexOf(false)
      if (broken !== -1) return '第 ' + (broken + 1) + ' 张图片加载失败，请检查本地原图后重新导出'
      void ${ROOT}.offsetHeight
      await document.fonts.ready
      if (Array.from(document.fonts).some(font => font.status === 'error')) return '字体加载失败，请检查后重新导出'
      for (const table of ${ROOT}.querySelectorAll('table')) {
        // 兼容旧稿中强制不换行的表头；只调整出图副本，仍超宽则明确停止。
        if (table.offsetWidth > ${WIDTH}) {
          for (const cell of table.querySelectorAll('th')) cell.style.whiteSpace = 'normal'
        }
        // 静态 PNG 不可滑动。只去掉紧跟该表格、列数一致的系统提示，不改正文。
        const hint = table.nextElementSibling
        const prefix = '← 表格共 ' + table.rows[0]?.cells.length + ' 列，'
        if (hint?.matches('p:not([style])') && hint.firstElementChild?.hasAttribute('leaf') &&
            [prefix + '可左右滑动查看完整内容 →', prefix + '如显示不全可尝试左右滑动查看 →'].includes(hint.textContent)) hint.remove()
      }
      await ${FRAME}
      return ''
    })()`) as string
    if (failure) throw new Error(failure)
    return render(window)
  }
  try {
    return await Promise.race([
      run(),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error('出图超时，请检查图片和字体是否可用，或拆分正文后重试')), 30_000)
      })
    ])
  } finally {
    clearTimeout(timeout)
    if (!window.isDestroyed()) window.destroy()
  }
}

/**
 * requestAnimationFrame 只是布局完成，不保证桌面合成器已交付本帧。分数缩放屏曾偶发截到
 * 上一页甚至初始空白画面。在实际画布外多留 12px，以随页变化的灰块校验这次截图，
 * 只在匹配后取正文区域；校验区不写进成品，也不改变正文的 375px 换行宽度。
 */
async function capture(window: BrowserWindow, width: number, height: number, page = 1): Promise<Buffer> {
  const stamp = 10 + page * 10
  const canvasHeight = height + GUARD_HEIGHT
  const ratio = await window.webContents.executeJavaScript(`(async () => {
    if (innerWidth < ${width} || innerHeight < ${canvasHeight}) return 0
    const marker = document.querySelector('body > [data-render-stamp]') || document.createElement('i')
    marker.dataset.renderStamp = ''
    marker.style.cssText = 'position:fixed;left:0;top:${height + 3}px;width:16px;height:6px;background:rgb(${stamp},${stamp},${stamp})'
    document.body.append(marker)
    await ${FRAME}
    return devicePixelRatio
  })()`) as number
  if (!ratio) throw new Error('当前显示环境无法容纳完整画面，请拆分正文后导出')
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) await window.webContents.executeJavaScript(FRAME)
    const image = await window.webContents.capturePage({ x: 0, y: 0, width, height: canvasHeight })
    const size = image.getSize()
    if (image.isEmpty() || Math.abs(size.width - width * ratio) > 1 || Math.abs(size.height - canvasHeight * ratio) > 1) continue
    const pixel = image.crop({ x: Math.floor(8 * ratio), y: Math.floor((height + 6) * ratio), width: 1, height: 1 }).toBitmap()
    if (pixel.length < 4 || !pixel.subarray(0, 3).every(channel => Math.abs(channel - stamp) < 4)) continue
    // capturePage 的返回值按设备缩放且可能取整，先裁实际像素区域，再同时归一宽高。
    const content = image.crop({ x: 0, y: 0, width: size.width, height: Math.ceil(height * ratio) })
    return (ratio === 1 ? content : content.resize({ width, height })).toPNG()
  }
  throw new Error(`第 ${page} 页未能完整截图，已停止导出，请重试`)
}

async function measureLongImage(window: BrowserWindow): Promise<number> {
  const result = await window.webContents.executeJavaScript(`(() => {
    const root = ${ROOT}
    // 带滚动条的子容器即使不撑开根节点，截成静态图片也会丢失内容。
    for (const node of root.querySelectorAll('*')) {
      if (!node.clientWidth || !node.clientHeight) continue
      const style = getComputedStyle(node)
      if (style.overflowX !== 'visible' && node.scrollWidth > node.clientWidth + 1) return -1
      if (style.overflowY !== 'visible' && node.scrollHeight > node.clientHeight + 1) return -1
    }
    if (root.scrollWidth > ${WIDTH}) return -1
    return Math.ceil(Math.max(root.getBoundingClientRect().height, root.scrollHeight))
  })()`) as number
  if (!Number.isFinite(result) || result < 0) throw new Error('内容超出长图可见范围，请检查表格、固定宽高或滚动区域')
  if (result > MAX_HEIGHT) throw new Error(`长图高度为 ${result}px，超过 ${MAX_HEIGHT}px 上限。请拆分正文，或为小红书稿选择「导出分页图」`)
  return Math.max(200, result)
}

/** 保持原有单张 PNG 契约；包括首尾外边距，拒绝截断的长图。 */
export async function renderLayoutLongImage(html: string): Promise<Buffer> {
  return withImageWindow(html, false, async window => {
    const height = await measureLongImage(window)
    window.setContentSize(WIDTH, height + GUARD_HEIGHT)
    await window.webContents.executeJavaScript(FRAME)
    if (await measureLongImage(window) !== height) throw new Error('出图时正文高度发生变化，请检查使用相对窗口高度的样式')
    return capture(window, WIDTH, height)
  })
}

// 使用排版引擎的多栏分片，不按固定像素切长图。每栏仍按 375 CSS px 换行；
// 以 2.4 倍排印到 900 × 1224 的内容区，卡片四周留白，页码位于正文之外。
const PAGE_SCALE = 2.4
const PAGE_HEIGHT = 510
const COLUMN_GAP = 25
const PAGE_STEP = (WIDTH + COLUMN_GAP) * PAGE_SCALE
const PAGE_STYLE = `
  body{position:relative;background:#f9faf8;height:${PUBLISH_CARD_HEIGHT}px;font-family:"Noto Sans SC","PingFang SC","Microsoft YaHei",sans-serif}
  main{position:absolute;left:90px;top:86px;width:${WIDTH * PAGE_SCALE}px;height:${PAGE_HEIGHT * PAGE_SCALE}px;overflow:hidden}
  #${MOCK_CONTAINER_ID}{position:relative;width:${WIDTH}px;height:${PAGE_HEIGHT}px;columns:1;column-fill:auto;
    column-gap:${COLUMN_GAP}px;transform:scale(${PAGE_SCALE});transform-origin:top left;orphans:2;widows:2}
  h1,h2,h3,h4,h5,h6{break-after:avoid}
  h1,h2,h3,h4,h5,h6,tr,img,figure,.mly-image-block{break-inside:avoid}
  img{max-height:390px;max-width:100%;object-fit:contain}
  footer{position:absolute;bottom:54px;left:90px;right:90px;border-top:2px solid #cfd8ce;
    padding-top:18px;text-align:right;font-size:26px;letter-spacing:3px;font-variant-numeric:tabular-nums;color:#33594c}`

/** 逐行检查实际落点。不能完整放进任一栏的内容必须报错，而非产生缺行、半图或空白页。 */
async function countPages(window: BrowserWindow): Promise<number> {
  const count = await window.webContents.executeJavaScript(`(() => {
    const root = ${ROOT}
    const area = root.getBoundingClientRect()
    const pages = new Set()
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT)
    const range = document.createRange()
    while (walker.nextNode()) {
      const node = walker.currentNode
      if (node.nodeType === Node.TEXT_NODE) {
        if (!node.textContent.trim()) continue
        range.selectNodeContents(node)
      } else if (node.matches('img,hr')) range.selectNode(node)
      else continue
      const lines = range.getClientRects()
      if (!lines.length) return -1
      for (const line of lines) {
        if (!line.width || !line.height) continue
        const index = Math.floor((line.left - area.left + 1) / ${PAGE_STEP})
        const right = area.right + index * ${PAGE_STEP}
        if (index < 0 || line.right > right + 1 || line.top < area.top - 1 || line.bottom > area.bottom + 1) return -1
        if (index >= ${MAX_PAGES}) return index + 1
        pages.add(index)
      }
    }
    return pages.size && pages.size === Math.max(...pages) + 1 ? pages.size : -1
  })()`) as number
  if (!Number.isInteger(count) || count < 1) throw new Error('无法完整分页，请检查过宽的表格、过高的图片或空白内容')
  if (count > MAX_PAGES) throw new Error(`图文包最多 ${MAX_PAGES} 页，请拆分正文后导出`)
  return count
}

export async function renderLayoutPages(html: string): Promise<PublishCardExportImage[]> {
  return withImageWindow(html, true, async window => {
    const count = await countPages(window)
    const images: PublishCardExportImage[] = []
    let bytes = 0
    for (let index = 0; index < count; index++) {
      const sequence = String(index + 1).padStart(2, '0')
      await window.webContents.executeJavaScript(`(() => {
        ${ROOT}.style.left = '${-index * PAGE_STEP}px'
        document.querySelector('body > footer').textContent = '${sequence} / ${String(count).padStart(2, '0')}'
      })()`)
      const data = await capture(window, PUBLISH_CARD_WIDTH, PUBLISH_CARD_HEIGHT, index + 1)
      bytes += data.length
      if (bytes > 32_000_000) throw new Error('分页图片总大小超过发布管理导入上限，请拆分正文后导出')
      images.push({ fileName: sequence + '.png', data })
    }
    return images
  })
}

import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { electron } from './lib/electron-test.mjs'

// 1x1 有效 PNG，作为「用户本地图片」的替身
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64')

const root = await mkdtemp(join(tmpdir(), 'moliu-visual-smoke-'))
const executablePath = process.env.MOLIU_EXECUTABLE ? resolve(process.env.MOLIU_EXECUTABLE) : resolve('node_modules/electron/dist/electron.exe')
const app = await electron.launch({
  executablePath,
  args: process.env.MOLIU_EXECUTABLE ? [] : ['.'],
  env: { ...process.env, MOLIU_USER_DATA_DIR: root }
})

async function openImageTools(page) {
  const tools = page.locator('.article-extra-tools')
  if (!(await tools.evaluate(element => element.open))) await tools.locator('summary').click()
}

async function insertImage(page, index) {
  await openImageTools(page)
  await page.getByRole('button', { name: '插入配图' }).click()
  await page.getByRole('option').filter({ hasText: new RegExp(`^文内图 ${index}`) }).click()
}

try {
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  page.on('pageerror', (error) => console.error(`renderer:error: ${error.message}`))

  const data = await page.evaluate(async (png) => {
    const article = await window.moliu.articles.save({ materialIds: [], manualOutline: '', status: 'draft', rawMarkdown: '# 测试文章\n\n正文', source: 'manual' })
    const pack = await window.moliu.visuals.createManualPack(article.id)
    for (const slot of [0, 1]) await window.moliu.visuals.importImageData({
      packId: pack.id, kind: 'inline', slot, prompt: '本地图片', fileName: 'local.png', data: Uint8Array.from(png).buffer
    })
    return { articleId: article.id }
  }, [...PNG])
  const guideDismiss = page.getByRole('button', { name: '稍后再说', exact: true })
  if (await guideDismiss.isVisible()) await guideDismiss.click()

  // F11：本地图片进入正文，用户不需要手写 moliu-asset 地址
  await page.getByRole('button', { name: '文章创作' }).click()
  await page.locator('.article-list-item').filter({ hasText: '测试文章' }).click()
  await page.getByRole('button', { name: '源码编辑' }).click()
  await openImageTools(page)
  const insertButton = page.getByRole('button', { name: '插入配图' })
  await insertButton.waitFor()
  if (!(await insertButton.isEnabled()) || !(await insertButton.innerText()).includes('2 张')) throw new Error('插入配图入口未就绪')
  await insertImage(page, 1)
  await insertImage(page, 2)
  const markdown = await page.locator('textarea[name="articleMarkdown"]').inputValue()
  const inserted = markdown.match(/moliu-asset:\/\/assets\/[^)\s]+/g) ?? []
  if (inserted.length !== 2) throw new Error(`正文中只找到 ${inserted.length} 个图片地址，期望 2 个`)
  if (!/\n\n!\[[^\]]*\]\(moliu-asset/.test(markdown)) throw new Error('配图没有另起一段，会和正文粘连')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await page.getByText('手动编辑已保存为新版本').waitFor()

  // 图片要能走到排版稿，并在导出时内嵌成 data URI（离线单文件可打开）
  const exported = await page.evaluate(async ({ articleId, targetDir }) => {
    const layout = await window.moliu.layouts.create({ articleId, platform: 'wechat' })
    const result = await window.moliu.app.exportArticle({ articleId, format: 'html', targetDir })
    return { images: (layout.html.match(/<img/g) ?? []).length, path: result.path }
  }, { articleId: data.articleId, targetDir: join(root, 'exports') })
  if (exported.images !== 2) throw new Error(`排版稿中只有 ${exported.images} 张图片，期望 2 张`)
  if (!exported.path) throw new Error('HTML 导出未落到目标目录')
  const html = await readFile(exported.path, 'utf8')
  const inlined = html.match(/data:image\/png;base64,/g) ?? []
  if (inlined.length !== 2) throw new Error(`导出 HTML 内嵌了 ${inlined.length} 张图片，期望 2 张`)
  console.log('Visual smoke passed: local images without an image model, images inserted into the body, rendered in layout, inlined as data URIs on export')
} finally {
  await app.close()
  await rm(root, { recursive: true, force: true })
}

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { electron } from './lib/electron-test.mjs'

const root = await mkdtemp(join(tmpdir(), 'moliu-visual-import-'))
const app = await electron.launch({
  executablePath: resolve(process.env.MOLIU_EXECUTABLE || 'node_modules/electron/dist/electron.exe'),
  args: process.env.MOLIU_EXECUTABLE ? [] : ['.'],
  env: { ...process.env, MOLIU_USER_DATA_DIR: root }
})
try {
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.evaluate(() => localStorage.setItem('moliu:first-creation-guide:v1', 'done'))
  const article = await page.evaluate(() => window.moliu.articles.save({ materialIds: [], manualOutline: '', status: 'draft', rawMarkdown: '# 配图导入验收\n\n用于定位的正文。', source: 'manual' }))
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.evaluate(id => { location.hash = `/visuals?articleId=${encodeURIComponent(id)}` }, article.id)
  await page.getByRole('button', { name: '导入方案' }).click()
  const dialog = page.getByRole('dialog', { name: '导入配图方案' })
  const content = dialog.locator('textarea[name="importContent"]')
  await content.fill('{无效 JSON')
  await dialog.getByRole('button', { name: '解析预览' }).click()
  await dialog.getByRole('alert').waitFor()
  await content.fill(JSON.stringify({ cover: { visual: '封面', prompt: '验收封面提示', overlayText: '' }, inlineImages: [{ location: '用于定位的正文。', purpose: '说明', ratio: '16:9', prompt: '验收插图提示', alt: '插图' }], releaseImages: [] }))
  await dialog.getByRole('button', { name: '解析预览' }).click()
  await dialog.getByRole('region', { name: '导入预览' }).getByText(/验收封面提示/).waitFor()
  await dialog.getByRole('button', { name: '导入 1 条' }).click()
  await dialog.waitFor({ state: 'hidden' })
  const plans = await page.evaluate(id => window.moliu.visuals.studio.plans(id), article.id)
  if (!plans.some(plan => plan.pictures.some(picture => picture.prompt === '验收封面提示') && plan.pictures.some(picture => picture.prompt === '验收插图提示' && picture.anchor.block === '用于定位的正文。'))) throw new Error('配图方案未保存到所选文章或插图位置不正确')
  console.log('Visual import smoke passed: invalid JSON, preview, selected article and inline anchor')
} finally {
  await app.close()
  if (!root.startsWith(`${resolve(tmpdir())}${sep}moliu-visual-import-`)) throw new Error('Refusing to clean an unexpected smoke-test directory')
  await rm(root, { recursive: true, force: true })
}

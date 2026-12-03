import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { electron } from './lib/electron-test.mjs'
import { capture } from './lib/evidence.mjs'

const root = await mkdtemp(join(tmpdir(), 'moliu-layout-import-'))
const app = await electron.launch({
  executablePath: resolve(process.env.MOLIU_EXECUTABLE || 'node_modules/electron/dist/electron.exe'),
  args: process.env.MOLIU_EXECUTABLE ? [] : ['.'],
  env: { ...process.env, MOLIU_USER_DATA_DIR: root }
})
try {
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.evaluate(() => localStorage.setItem('moliu:first-creation-guide:v1', 'done'))
  const article = await page.evaluate(() => window.moliu.articles.save({ materialIds: [], manualOutline: '', status: 'draft', rawMarkdown: '# 排版导入验收\n\n原稿正文', source: 'manual' }))
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.evaluate(id => { location.hash = `/layouts?articleId=${encodeURIComponent(id)}` }, article.id)
  await page.getByRole('button', { name: '导入 HTML' }).click()
  const dialog = page.getByRole('dialog', { name: '导入排版稿' })
  const content = dialog.locator('textarea[name="importContent"]')
  await content.fill('{无效 JSON')
  await dialog.getByRole('button', { name: '解析预览' }).click()
  await dialog.getByRole('alert').waitFor()
  await content.fill(JSON.stringify({ title: '外部排版验收', html: '<section><p>已导入的排版内容</p></section>' }))
  await dialog.getByRole('button', { name: '解析预览' }).click()
  await dialog.getByRole('region', { name: '导入预览' }).getByText(/外部排版验收/).first().waitFor()
  await dialog.getByRole('button', { name: '导入 1 条' }).click()
  await dialog.waitFor({ state: 'hidden' })
  const layouts = await page.evaluate(id => window.moliu.layouts.list(id), article.id)
  if (!layouts.some(layout => layout.title === '外部排版验收' && layout.html.includes('已导入的排版内容'))) throw new Error('排版导入未保存到所选文章')
  await page.setViewportSize({ width: 1280, height: 1024 })
  await page.frameLocator('iframe[title="公众号排版预览"]').getByText('已导入的排版内容').waitFor()
  await capture(page, { path: resolve('artifacts/layout-import-real.png'), animations: 'disabled' })
  await page.getByRole('button', { name: '导入 HTML' }).click()
  await content.fill(JSON.stringify({ title: '另一份排版验收', html: '<section><p>第二份排版内容</p></section>' }))
  await dialog.getByRole('button', { name: '解析预览' }).click()
  await dialog.getByRole('button', { name: '导入 1 条' }).click()
  await dialog.waitFor({ state: 'hidden' })
  await page.locator('.layout-version-item').filter({ hasText: '外部排版验收' }).click()
  await page.frameLocator('iframe[title="公众号排版预览"]').getByText('已导入的排版内容').waitFor()
  await page.locator('.layout-version-item').filter({ hasText: '另一份排版验收' }).click()
  await page.frameLocator('iframe[title="公众号排版预览"]').getByText('第二份排版内容').waitFor()
  await page.setViewportSize({ width: 960, height: 640 })
  await page.locator('.layout-version-item').filter({ hasText: '外部排版验收' }).scrollIntoViewIfNeeded()
  await page.locator('.layout-version-item').filter({ hasText: '外部排版验收' }).click()
  await page.frameLocator('iframe[title="公众号排版预览"]').getByText('已导入的排版内容').waitFor()
  if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) throw new Error('窄窗口下排版稿列表造成横向溢出')
  console.log('Layout import smoke passed: invalid JSON, preview and persistence to selected article')
} finally {
  await app.close()
  if (!root.startsWith(`${resolve(tmpdir())}${sep}moliu-layout-import-`)) throw new Error('Refusing to clean an unexpected smoke-test directory')
  await rm(root, { recursive: true, force: true })
}

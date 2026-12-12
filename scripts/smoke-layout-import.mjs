import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { electron } from './lib/electron-test.mjs'
import assert from 'node:assert/strict'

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
  const article = await page.evaluate(() => window.moliu.articles.save({ materialIds: [], manualOutline: '', status: 'draft', rawMarkdown: '# 排版验收\n\n原稿正文', source: 'manual' }))
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.evaluate(id => { location.hash = `/layouts?articleId=${encodeURIComponent(id)}` }, article.id)
  await page.getByRole('button', { name: '生成排版稿', exact: true }).click()
  const frame = page.frameLocator('iframe[title="公众号排版预览"]')
  await frame.getByText('原稿正文').first().waitFor()
  assert.equal(await page.getByRole('button', { name: /导入 HTML|补件或暂存材料/ }).count(), 0)
  await assert.rejects(page.evaluate(() => window.moliu.imports.preview({ kind: 'layout', format: 'html', content: '<p>外部稿</p>' })))
  assert.equal((await page.evaluate(id => window.moliu.layouts.list(id), article.id)).length, 1)
  await page.setViewportSize({ width: 960, height: 640 })
  await page.locator('.layout-more-actions > summary').click()
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] })
  }, root)
  await page.getByRole('button', { name: '导出 HTML 文件' }).click()
  await page.getByText(/已导出单文件 HTML/).waitFor()
  const exports = (await readdir(root)).filter(name => name.endsWith('.html'))
  assert.equal(exports.length, 1)
  assert.match(await readFile(join(root, exports[0]), 'utf8'), /原稿正文/)
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '查看实时预览' }).click()
  await page.locator('.layout-version-item').first().click()
  await frame.getByText('原稿正文').first().waitFor()
  if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) throw new Error('窄窗口下排版稿列表造成横向溢出')
  console.log('Layout smoke passed: HTML import removed, generation, preview and HTML export retained')
} finally {
  await app.close()
  if (!root.startsWith(`${resolve(tmpdir())}${sep}moliu-layout-import-`)) throw new Error('Refusing to clean an unexpected smoke-test directory')
  await rm(root, { recursive: true, force: true })
}

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { electron } from './lib/electron-test.mjs'
import { capture } from './lib/evidence.mjs'

const root = await mkdtemp(join(tmpdir(), 'moliu-article-import-'))
const app = await electron.launch({
  executablePath: resolve(process.env.MOLIU_EXECUTABLE || 'node_modules/electron/dist/electron.exe'),
  args: process.env.MOLIU_EXECUTABLE ? [] : ['.'],
  env: { ...process.env, MOLIU_USER_DATA_DIR: root }
})
try {
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.evaluate(() => localStorage.setItem('moliu:first-creation-guide:v1', 'done'))
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: '文章创作', exact: true }).click()
  const menu = page.locator('.article-more-actions').filter({ has: page.locator('button').filter({ hasText: '导入现成稿' }) })
  async function openImport() {
    await menu.locator('summary').click()
    await menu.getByRole('button', { name: '导入现成稿' }).click()
  }
  await openImport()
  const dialog = page.getByRole('dialog', { name: '导入现成文章' })
  const importButton = dialog.getByRole('button', { name: '导入粘贴内容' })
  await page.setViewportSize({ width: 960, height: 640 })
  const bounds = await dialog.evaluate(el => {
    const body = el.querySelector('.modal-scroll-body').getBoundingClientRect()
    const footer = el.querySelector('footer').getBoundingClientRect()
    return { bodyBottom: body.bottom, footerTop: footer.top, footerBottom: footer.bottom, height: innerHeight }
  })
  if (bounds.bodyBottom > bounds.footerTop + 1 || bounds.footerBottom > bounds.height) throw new Error('短窗口中导入文章操作区被遮挡')
  await capture(page, { path: resolve('artifacts/article-import-960.png'), animations: 'disabled' })
  if (!(await importButton.isDisabled())) throw new Error('空内容不应导入')
  await dialog.locator('textarea[name="importMarkdown"]').fill('# 取消导入\n\n不应保存。')
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  if ((await page.evaluate(() => window.moliu.articles.listSummaries({ limit: 30 }))).items.length) throw new Error('取消导入后文章被保存')
  await openImport()
  await dialog.locator('textarea[name="importMarkdown"]').fill('# 文章导入验收\n\n粘贴正文内容。')
  await importButton.click()
  await dialog.waitFor({ state: 'hidden' })
  const saved = await page.evaluate(async () => {
    const summaries = await window.moliu.articles.listSummaries({ limit: 30 })
    return summaries.items.length ? window.moliu.articles.get(summaries.items[0].id) : null
  })
  if (!saved?.rawMarkdown.includes('文章导入验收') || !saved.rawMarkdown.includes('粘贴正文内容。')) throw new Error('导入的文章内容未保存')
  await openImport()
  await dialog.getByRole('button', { name: '从空白稿开始写' }).click()
  await dialog.waitFor({ state: 'hidden' })
  const summaries = await page.evaluate(() => window.moliu.articles.listSummaries({ limit: 30 }))
  if (summaries.total !== 2 || !summaries.items.some(item => item.title === '未命名文章')) throw new Error('空白稿没有创建')
  console.log('Article import smoke passed: empty input, cancellation and persisted Markdown')
} finally {
  await app.close()
  if (!root.startsWith(`${resolve(tmpdir())}${sep}moliu-article-import-`)) throw new Error('Refusing to clean an unexpected smoke-test directory')
  await rm(root, { recursive: true, force: true })
}

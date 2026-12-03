import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { electron } from './lib/electron-test.mjs'

const root = await mkdtemp(join(tmpdir(), 'moliu-delivery-import-'))
const app = await electron.launch({
  executablePath: resolve(process.env.MOLIU_EXECUTABLE || 'node_modules/electron/dist/electron.exe'),
  args: process.env.MOLIU_EXECUTABLE ? [] : ['.'],
  env: { ...process.env, MOLIU_USER_DATA_DIR: root }
})
try {
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.evaluate(() => localStorage.setItem('moliu:first-creation-guide:v1', 'done'))
  const data = await page.evaluate(async () => {
    const article = await window.moliu.articles.save({ materialIds: [], manualOutline: '', status: 'draft', rawMarkdown: '# 交付导入验收\n\n正文内容。', source: 'manual' })
    const layout = await window.moliu.layouts.create({ articleId: article.id, platform: 'wechat' })
    return { articleId: article.id, layoutId: layout.id }
  })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.evaluate(id => { location.hash = `/publishing?articleId=${encodeURIComponent(id)}` }, data.articleId)
  await page.getByRole('button', { name: '导入交付信息' }).click()
  const dialog = page.getByRole('dialog', { name: '导入交付信息' })
  const content = dialog.locator('textarea[name="importContent"]')
  await content.fill('{无效 JSON')
  await dialog.getByRole('button', { name: '解析预览' }).click()
  await dialog.getByRole('alert').waitFor()
  await content.fill(JSON.stringify({ author: '验收作者', digest: '验收摘要', contentSourceUrl: 'https://example.com/source' }))
  await dialog.getByRole('button', { name: '解析预览' }).click()
  await dialog.getByRole('region', { name: '导入预览' }).getByText(/验收作者/).waitFor()
  await dialog.getByRole('button', { name: '导入 1 条' }).click()
  await dialog.waitFor({ state: 'hidden' })
  const form = await page.evaluate(id => window.moliu.publishing.getForm(id), data.articleId)
  if (form?.layoutId !== data.layoutId || form.author !== '验收作者' || form.digest !== '验收摘要' || form.contentSourceUrl !== 'https://example.com/source') throw new Error('交付信息未保存到所选文章和排版稿')
  console.log('Delivery import smoke passed: invalid JSON, preview, article and layout association')
} finally {
  await app.close()
  if (!root.startsWith(`${resolve(tmpdir())}${sep}moliu-delivery-import-`)) throw new Error('Refusing to clean an unexpected smoke-test directory')
  await rm(root, { recursive: true, force: true })
}

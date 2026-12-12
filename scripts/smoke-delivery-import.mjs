import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { electron } from './lib/electron-test.mjs'
import { capture } from './lib/evidence.mjs'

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
    await window.moliu.publishing.saveForm({ articleId: article.id, layoutId: layout.id, appId: '', coverAssetId: '', thumbMediaId: '', author: '原作者', digest: '原摘要', contentSourceUrl: 'https://example.com/old' })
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
  await content.fill(JSON.stringify({ writer: '验收作者' }))
  await dialog.getByRole('button', { name: '解析预览' }).click()
  await dialog.getByRole('region', { name: '导入预览' }).getByText(/验收作者/).waitFor()
  await dialog.getByRole('button', { name: '导入 1 条' }).click()
  await dialog.getByText(/请将至少一个字段映射/).waitFor()
  if ((await content.inputValue()) !== JSON.stringify({ writer: '验收作者' })) throw new Error('映射失败后原始输入丢失')
  const originalForm = await page.evaluate(id => window.moliu.publishing.getForm(id), data.articleId)
  if (originalForm?.author !== '原作者' || originalForm.digest !== '原摘要') throw new Error('映射失败后原有表单被覆盖')
  await dialog.locator('.import-mapping > summary').click()
  await dialog.getByRole('button', { name: 'writer 映射到' }).click()
  await page.getByRole('option', { name: 'author', exact: true }).click()
  await dialog.getByRole('button', { name: '只重试失败项' }).click()
  await page.getByRole('dialog', { name: '替换作者？' }).getByRole('button', { name: '采用导入值' }).click()
  await dialog.waitFor({ state: 'hidden' })
  const form = await page.evaluate(id => window.moliu.publishing.getForm(id), data.articleId)
  if (form?.layoutId !== data.layoutId || form.author !== '验收作者' || form.digest !== '原摘要' || form.contentSourceUrl !== 'https://example.com/old') throw new Error('交付信息映射或原有未导入字段保存失败')
  await page.setViewportSize({ width: 1280, height: 1024 })
  await page.locator('.delivery-issues').first().waitFor()
  if (!(await page.locator('.publish-section-foot').getByRole('button', { name: '推送草稿箱' }).isDisabled())) throw new Error('缺少公众号连接或封面时不应允许推送')
  await capture(page, { path: resolve('artifacts/publishing-real-preflight.png'), animations: 'disabled' })
  console.log('Delivery import smoke passed: invalid JSON, preview, article and layout association')
} finally {
  await app.close()
  if (!root.startsWith(`${resolve(tmpdir())}${sep}moliu-delivery-import-`)) throw new Error('Refusing to clean an unexpected smoke-test directory')
  await rm(root, { recursive: true, force: true })
}

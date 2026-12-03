import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { electron } from './lib/electron-test.mjs'

// Use a disposable profile: backup and confirmation checks must not touch user data.
const userDataDir = await mkdtemp(join(tmpdir(), 'moliu-data-page-'))
const application = await electron.launch({
  executablePath: process.env.MOLIU_EXECUTABLE ? resolve(process.env.MOLIU_EXECUTABLE) : resolve('node_modules/electron/dist/electron.exe'),
  args: process.env.MOLIU_EXECUTABLE ? [] : ['.'],
  env: { ...process.env, MOLIU_USER_DATA_DIR: userDataDir }
})

try {
  const page = await application.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.evaluate(() => localStorage.setItem('moliu:first-creation-guide:v1', 'done'))
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: '数据与备份', exact: true }).click()
  await page.getByText('还没有本地备份').waitFor()
  await page.setViewportSize({ width: 1280, height: 1024 })
  const headingHeight = await page.locator('.data-section-heading').evaluate(el => el.getBoundingClientRect().height)
  if (headingHeight > 34) throw new Error(`备份记录标题高度偏离设计：${headingHeight}`)
  await mkdir(resolve('artifacts/backup-audit'), { recursive: true })
  await page.screenshot({ path: resolve('artifacts/backup-audit/empty.png'), animations: 'disabled' })
  await page.getByText('导出文件不包含模型访问密钥。').waitFor()
  const account = await page.evaluate(() => window.moliu.accounts.save({ fields: [{ id: crypto.randomUUID(), name: '账号名称', value: '备份验收账号', isDefault: true }], wizardAnswers: [], status: 'draft', source: 'manual' }))
  await page.getByRole('button', { name: '立即备份', exact: true }).click()
  const backup = page.locator('.data-backup-row').first()
  await backup.waitFor()
  await page.screenshot({ path: resolve('artifacts/backup-audit/populated.png'), animations: 'disabled' })
  await backup.getByRole('button', { name: '检查', exact: true }).click()
  await backup.getByRole('status').getByText('校验通过', { exact: false }).waitFor()
  await backup.getByRole('button', { name: '恢复', exact: true }).click()
  const confirmation = page.getByRole('dialog', { name: '恢复这份备份？' })
  await confirmation.waitFor()
  await confirmation.getByRole('button', { name: '取消', exact: true }).click()
  await confirmation.waitFor({ state: 'hidden' })
  await backup.waitFor()
  if (!(await page.evaluate(id => window.moliu.accounts.get(id), account.id))) throw new Error('取消恢复后现有账号数据丢失')
  console.log('Data page smoke passed: empty state, create, inspect and cancel restore')
} finally {
  await application.close()
  await rm(userDataDir, { recursive: true, force: true })
}

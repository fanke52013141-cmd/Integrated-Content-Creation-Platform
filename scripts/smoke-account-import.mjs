import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { electron } from './lib/electron-test.mjs'

const root = await mkdtemp(join(tmpdir(), 'moliu-account-import-'))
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
  await page.getByRole('button', { name: '账号定位', exact: true }).click()
  await page.getByRole('button', { name: '导入账号定位' }).click()
  const dialog = page.getByRole('dialog', { name: '导入账号定位' })
  const content = dialog.locator('textarea[name="importContent"]')
  await content.fill('{无效 JSON')
  await dialog.getByRole('button', { name: '导入', exact: true }).click()
  await dialog.getByRole('alert').waitFor()
  await content.fill(JSON.stringify({ '账号名称': '账号导入验收', '目标受众': '内容创作者', '写作风格': '清晰简洁' }))
  await dialog.getByRole('button', { name: '导入', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
  const account = await page.evaluate(async () => {
    const summary = (await window.moliu.accounts.list()).find(item => item.name === '账号导入验收')
    return summary && window.moliu.accounts.get(summary.id)
  })
  if (!account?.fields.some(field => field.name === '目标受众' && field.value === '内容创作者')) throw new Error('账号导入字段未保存')
  console.log('Account import smoke passed: invalid JSON and persisted account fields')
} finally {
  await app.close()
  if (!root.startsWith(`${resolve(tmpdir())}${sep}moliu-account-import-`)) throw new Error('Refusing to clean an unexpected smoke-test directory')
  await rm(root, { recursive: true, force: true })
}

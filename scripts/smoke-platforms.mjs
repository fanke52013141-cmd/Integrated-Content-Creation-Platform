import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { electron } from './lib/electron-test.mjs'
import { capture } from './lib/evidence.mjs'

const root = await mkdtemp(join(tmpdir(), 'moliu-platforms-smoke-'))
const app = await electron.launch({ executablePath: resolve('node_modules/electron/dist/electron.exe'), args: ['.'], env: { ...process.env, MOLIU_USER_DATA_DIR: root } })
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(20_000)
  page.on('pageerror', (error) => console.error('renderer:error:', error.message))
  await page.waitForLoadState('domcontentloaded')
  await page.locator('.first-creation-modal').waitFor({ state: 'visible', timeout: 5_000 }).catch(() => {})
  const guide = page.getByRole('button', { name: /稍后再说|先随便看看/ }).first()
  if (await guide.isVisible().catch(() => false)) await guide.click()

  await page.evaluate(() => localStorage.setItem('moliu:first-creation-guide:v1', 'done'))
  async function openAuthorization() {
    await page.getByRole('button', { name: '热点洞察', exact: true }).click()
    await page.locator('.hotspot-page-actions > summary').click()
    await page.locator('.hotspot-page-actions').getByRole('button', { name: '平台授权', exact: true }).click()
  }
  await openAuthorization()
  const dialog = page.getByRole('dialog', { name: '平台授权' })
  await dialog.getByText('新浪微博', { exact: true }).waitFor()
  await dialog.getByText('快手', { exact: true }).waitFor()
  if (!(await dialog.getByText('未授权', { exact: true }).isVisible())) throw new Error('初始微博状态应为未授权')

  await page.evaluate(async () => { await window.moliu.hotspots.saveWeiboCookie('SUB=smoke-test') })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await openAuthorization()
  await dialog.getByText(/已授权/).waitFor()

  await dialog.getByRole('button', { name: '清除授权' }).click()
  const confirm = page.getByRole('dialog', { name: '清除微博登录态？' })
  await confirm.getByRole('button', { name: '取消', exact: true }).click()
  await dialog.getByText(/已授权/).waitFor()
  await dialog.getByRole('button', { name: '清除授权' }).click()
  await confirm.getByRole('button', { name: '清除', exact: true }).click()
  await dialog.getByText('未授权', { exact: true }).waitFor()

  await capture(page, { path: resolve('artifacts/journey-2026-11-26/platforms-page.png'), animations: 'disabled' })
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  await page.getByRole('heading', { name: '热点洞察' }).waitFor()
  console.log('Platforms smoke passed: hotspot authorization dialog, status reload and clear confirmation')
} finally {
  await app.close().catch(() => {})
  if (!root.startsWith(join(tmpdir(), 'moliu-platforms-smoke-'))) throw new Error('Refusing to clean unexpected directory')
  await rm(root, { recursive: true, force: true })
}

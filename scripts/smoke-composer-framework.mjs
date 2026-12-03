import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { electron } from './lib/electron-test.mjs'
import { capture } from './lib/evidence.mjs'

const root = await mkdtemp(join(tmpdir(), 'moliu-composer-framework-'))
const app = await electron.launch({
  executablePath: resolve(process.env.MOLIU_EXECUTABLE || 'node_modules/electron/dist/electron.exe'),
  args: process.env.MOLIU_EXECUTABLE ? [] : ['.'],
  env: { ...process.env, MOLIU_USER_DATA_DIR: root }
})
try {
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.evaluate(() => localStorage.setItem('moliu:first-creation-guide:v1', 'done'))
  await page.evaluate(async () => {
    const material = await window.moliu.materials.addManual({ title: '框架引用验收素材', summary: '用于验证写作时继承素材' })
    await window.moliu.frameworks.save({ materialIds: [material.id], manualTopic: '关联素材的验收框架', status: 'locked', sections: [{ name: '标题', content: '关联素材的验收框架' }, { name: '开头', content: '从案例切入' }] })
  })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: '内容框架', exact: true }).click()
  const card = page.locator('.framework-card').filter({ hasText: '关联素材的验收框架' })
  await card.getByRole('button', { name: '写文章→' }).click()
  const composer = page.getByRole('dialog', { name: '新建草稿' })
  await composer.getByText('框架引用验收素材', { exact: true }).waitFor()
  const material = composer.locator('.material-picker-list label').filter({ hasText: '框架引用验收素材' })
  if (!(await material.getByRole('checkbox').isChecked())) throw new Error('框架引用素材没有带入新建草稿')
  await capture(page, { path: resolve('artifacts', 'composer-framework-material.png'), animations: 'disabled' })
  console.log('Composer smoke passed: framework handoff and inherited material selection')
} finally {
  await app.close()
  if (!root.startsWith(`${resolve(tmpdir())}${sep}moliu-composer-framework-`)) throw new Error('Refusing to clean an unexpected smoke-test directory')
  await rm(root, { recursive: true, force: true })
}

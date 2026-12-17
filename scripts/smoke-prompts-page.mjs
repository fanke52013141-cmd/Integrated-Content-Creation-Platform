import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { electron } from './lib/electron-test.mjs'

const userDataDir = await mkdtemp(join(tmpdir(), 'moliu-prompts-page-'))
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
  await page.getByRole('button', { name: '提示词', exact: true }).click()
  const tabs = page.getByRole('tablist', { name: '提示词列表' }).getByRole('tab')
  await tabs.nth(1).waitFor()
  const editor = page.locator('textarea[name="promptContent"]')
  await editor.waitFor()
  const original = await editor.inputValue()
  const content = `${original}\n测试补充要求`
  await editor.fill(content)
  await tabs.nth(1).click()
  const discard = page.getByRole('dialog', { name: '有未保存的修改' })
  await discard.getByRole('button', { name: '取消', exact: true }).click()
  if (await editor.inputValue() !== content) throw new Error('取消切换后提示词草稿未保留')
  await page.getByRole('button', { name: '保存为新版本' }).click()
  await page.getByText('提示词已保存为新版本').waitFor()
  const current = page.locator('.prompt-history-row[aria-current="true"]')
  await current.getByText('2.0', { exact: true }).waitFor()
  await page.getByRole('button', { name: '回滚到 1.0' }).click()
  const restore = page.getByRole('dialog', { name: '回滚版本' })
  await restore.getByRole('button', { name: '取消', exact: true }).click()
  if (await editor.inputValue() !== content) throw new Error('取消回滚后提示词内容发生变化')
  await page.getByRole('button', { name: '回滚到 1.0' }).click()
  await restore.getByRole('button', { name: '回滚', exact: true }).click()
  await page.waitForFunction(expected => document.querySelector('textarea[name="promptContent"]')?.value === expected, original)
  await page.locator('.prompt-history-row[aria-current="true"]').getByText('3.0', { exact: true }).waitFor()
  await page.getByRole('button', { name: '导入 JSON' }).click()
  const imported = page.getByRole('dialog', { name: '导入提示词' })
  const example = await imported.locator('.import-format-help code').innerText()
  JSON.parse(example)
  await imported.locator('textarea[name="importContent"]').fill(example)
  await imported.getByRole('button', { name: '解析预览' }).click()
  await imported.getByRole('button', { name: '导入 1 条' }).click()
  await imported.waitFor({ state: 'hidden' })
  const savedPrompt = await page.evaluate(async () => (await window.moliu.prompts.list()).find(item => item.key === 'topic.generate'))
  if (!savedPrompt?.activeContent.includes('根据已核验来源生成选题')) throw new Error('示例提示词未写入对应版本')
  await page.setViewportSize({ width: 1040, height: 720 })
  await tabs.filter({ hasText: '写文章' }).click()
  const writingSkills = page.getByRole('region', { name: '写作 Skill' })
  await writingSkills.getByRole('button', { name: '添加 Skill', exact: true }).scrollIntoViewIfNeeded()
  if (!await writingSkills.getByRole('button', { name: '添加 Skill', exact: true }).isVisible()) throw new Error('窄窗口下写作 Skill 操作不可见')
  console.log('Prompts page smoke passed: unsaved switch, version save, cancel rollback and example import')
} finally {
  await application.close()
  await rm(userDataDir, { recursive: true, force: true })
}

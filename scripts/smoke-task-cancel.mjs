import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { electron } from './lib/electron-test.mjs'

const root = await mkdtemp(join(tmpdir(), 'moliu-task-cancel-'))
let responseMode = 'delay'
const server = createServer((_request, response) => {
  if (responseMode === 'failure') { response.writeHead(500).end('test failure'); return }
  const timer = setTimeout(() => response.writeHead(500).end('delayed test response'), 15_000)
  response.on('close', () => clearTimeout(timer))
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const app = await electron.launch({
  executablePath: resolve(process.env.MOLIU_EXECUTABLE || 'node_modules/electron/dist/electron.exe'),
  args: process.env.MOLIU_EXECUTABLE ? [] : ['.'],
  env: { ...process.env, MOLIU_USER_DATA_DIR: root }
})
try {
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.evaluate(async port => {
    localStorage.setItem('moliu:first-creation-guide:v1', 'done')
    await window.moliu.providers.save({ displayName: '任务取消测试', protocol: 'openai-compatible', baseUrl: `http://127.0.0.1:${port}/v1`, defaultModel: 'cancel-test', enabled: true, isRelay: false, capabilities: {chat:true,jsonMode:true,streaming:false,vision:false,image:false}, models:[{modelId:'cancel-test',displayName:'任务取消测试',enabled:true,isDefault:true,reasoningVariants:[]}], apiKey:'test-key' })
  }, server.address().port)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: '选题生成', exact: true }).click()
  await page.locator('textarea[name="seedKeyword"]').fill('任务取消验收')
  await page.getByRole('group', { name: '数量' }).getByRole('button', { name: '1 条', exact: true }).click()
  await page.getByRole('button', { name: '生成 1 条选题' }).click()
  await page.waitForFunction(async () => (await window.moliu.generation.list(40)).some(task => task.domain === 'topics' && task.status === 'running'))
  await page.getByRole('button', { name: '生成任务', exact: true }).click()
  const taskDialog = page.getByRole('dialog', { name: '生成任务' })
  await taskDialog.getByRole('button', { name: '取消任务' }).click()
  await page.waitForFunction(async () => (await window.moliu.generation.list(40)).some(task => task.domain === 'topics' && task.status === 'cancelled'))
  await taskDialog.getByText('已取消', { exact: true }).waitFor()
  await taskDialog.getByRole('button', { name: '关闭', exact: true }).click()
  responseMode = 'failure'
  await page.getByRole('button', { name: '生成 1 条选题' }).waitFor({ state: 'visible' })
  await page.locator('textarea[name="seedKeyword"]').fill('任务失败验收')
  await page.getByRole('button', { name: '生成 1 条选题' }).click()
  await page.waitForFunction(async () => (await window.moliu.generation.list(40)).some(task => task.domain === 'topics' && task.status === 'failed'))
  await page.getByRole('button', { name: '生成任务', exact: true }).click()
  const failedRow = taskDialog.locator('.task-item').filter({ has: page.getByText('失败', { exact: true }) })
  if (!(await failedRow.locator('.task-item-detail').innerText()).trim()) throw new Error('失败任务没有显示失败原因')
  await failedRow.getByRole('button', { name: '查看结果与失败原因' }).click()
  await failedRow.locator('.task-candidate').getByRole('button', { name: '仅重试此条' }).waitFor()
  if (await failedRow.getByRole('button', { name: '打开结果' }).count()) throw new Error('没有成功候选时不应该显示打开结果')
  await taskDialog.getByRole('button', { name: '关闭', exact: true }).click()
  await taskDialog.waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: '创作台', exact: true }).click()
  const pending = page.locator('.home-pending')
  await pending.getByText('1 个任务需要检查').waitFor()
  await pending.getByRole('button', { name: '查看', exact: true }).click()
  await taskDialog.getByText('失败', { exact: true }).waitFor()
  console.log('Task smoke passed: cancellation and failed status persisted and displayed')
} finally {
  await app.close()
  await new Promise(resolve => server.close(resolve))
  if (!root.startsWith(`${resolve(tmpdir())}${sep}moliu-task-cancel-`)) throw new Error('Refusing to clean an unexpected smoke-test directory')
  await rm(root, { recursive: true, force: true })
}

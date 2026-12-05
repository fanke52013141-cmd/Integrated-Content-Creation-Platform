import { mkdir, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { electron } from './lib/electron-test.mjs'
import { capture } from './lib/evidence.mjs'

// 本地 mock 模型服务：供应商保存前会先做连接测试（测试通过才允许保存），
// 因此冒烟用本地服务而非真实厂商端点，既过门禁又不依赖外网。
const modelServer = createServer((request, response) => {
  if (request.method !== 'POST' || !request.url?.endsWith('/chat/completions')) return response.writeHead(404).end()
  response.setHeader('Content-Type', 'application/json')
  response.end(JSON.stringify({
    model: 'moliu-smoke',
    choices: [{ message: { content: '# 冒烟测试\n\n正文。' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 10, completion_tokens: 10 }
  }))
})
await new Promise((resolve) => modelServer.listen(0, '127.0.0.1', resolve))
const modelPort = modelServer.address()?.port
if (!modelPort) throw new Error('Mock model server did not start')

const artifactDir = resolve('artifacts')
await mkdir(artifactDir, { recursive: true })
const userDataDir = resolve(tmpdir(), `moliu-electron-smoke-${Date.now()}`)
const executablePath = process.env.MOLIU_EXECUTABLE
  ? resolve(process.env.MOLIU_EXECUTABLE)
  : resolve('node_modules/electron/dist/electron.exe')
const applicationArgs = process.env.MOLIU_EXECUTABLE ? [] : ['.']

async function launchApplication() {
  return electron.launch({
    executablePath,
    args: applicationArgs,
    env: {
      ...process.env,
      MOLIU_USER_DATA_DIR: userDataDir
    }
  })
}

let application = await launchApplication()

try {
  const window = await application.firstWindow()
  window.on('console', (message) => console.log(`renderer:${message.type()}: ${message.text()}`))
  window.on('pageerror', (error) => console.error(`renderer:error: ${error.message}`))
  await window.waitForLoadState('domcontentloaded')
  await window.waitForTimeout(1_000)
  console.log(`renderer:url: ${window.url()}`)
  console.log(`renderer:body: ${(await window.locator('body').innerText()).slice(0, 500)}`)
  await capture(window, { path: resolve(artifactDir, 'smoke-debug.png') })
  // 启动落在创作台。
  await window.getByRole('heading', { name: '创作台' }).waitFor({ timeout: 10_000 })
  await capture(window, { path: resolve(artifactDir, 'dashboard.png') })

  await window.getByRole('button', { name: '模型配置' }).first().click()
  await window.getByRole('heading', { name: '模型配置' }).waitFor()
  await window.getByRole('button', { name: '新增配置' }).click()
  await window.getByLabel('显示名称').fill('本地冒烟模型')
  await window.getByLabel('接口地址').fill(`http://127.0.0.1:${modelPort}/v1`)
  await window.locator('.provider-editor').getByLabel(/访问密钥/).fill('sk-smoke-secret')
  await window.getByLabel('显示别名').fill('Smoke Model')
  await window.getByLabel('模型标识').fill('moliu-smoke')
  await window.locator('.provider-editor').getByRole('button', { name: '测试并加密保存' }).click()
  await window.getByText('供应商配置已加密保存').waitFor()

  await window.getByRole('button', { name: '账号定位' }).click()
  await window.getByRole('heading', { name: '账号定位' }).waitFor()
  await window.getByRole('button', { name: '新建账号' }).first().click()
  await window.getByPlaceholder('在这里写下你的想法…').waitFor()
  await capture(window, { path: resolve(artifactDir, 'account-wizard.png') })

  await window.getByPlaceholder('在这里写下你的想法…').fill('心流验收号')
  await window.getByRole('button', { name: '保存并继续' }).click()
  for (let index = 0; index < 6; index += 1) {
    await window.getByRole('button', { name: '跳过这一问' }).click()
  }
  await window.getByRole('button', { name: '手动填写字段' }).click()
  await window.getByRole('button', { name: '默认公众号模板', exact: true }).click()
  await window.getByRole('option', { name: '现代极简', exact: true }).click()
  await window.getByRole('button', { name: '保存为草稿' }).click()
  await window.getByRole('heading', { name: '心流验收号', level: 1, exact: true }).waitFor()
  await window.getByRole('button', { name: '保存并锁定' }).click()
  await window.waitForFunction(async () => {
    const account = (await window.moliu.accounts.list()).find(item => item.name === '心流验收号')
    return account && (await window.moliu.layouts.getAccountDefault(account.id, 'wechat'))?.themeId === 'modern'
  })
  await window.waitForFunction(async () => (await window.moliu.accounts.list()).some(account => account.name === '心流验收号' && account.status === 'locked'))
  await capture(window, { path: resolve(artifactDir, 'account-locked.png') })
} finally {
  await application.close()
}

const database = new DatabaseSync(resolve(userDataDir, 'moliu.db'))
const secretRow = database.prepare('SELECT encrypted_key FROM provider_secrets LIMIT 1').get()
database.close()
if (!secretRow || Buffer.from(secretRow.encrypted_key).toString('utf8').includes('sk-smoke-secret')) {
  throw new Error('Encrypted provider secret verification failed')
}

application = await launchApplication()
try {
  const window = await application.firstWindow()
  await window.getByText('心流验收号').first().waitFor()
  console.log('Electron smoke test passed: account persisted after restart')
} finally {
  await application.close()
}

// mock 服务与临时数据目录必须显式释放，否则事件循环不退出，批量回归会卡在这里
await new Promise((done) => modelServer.close(done))
const requiredPrefix = `${resolve(tmpdir())}${sep}moliu-electron-smoke-`
if (!userDataDir.startsWith(requiredPrefix)) throw new Error('Refusing to clean an unexpected smoke-test directory')
await rm(userDataDir, { recursive: true, force: true })

import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { electron } from './lib/electron-test.mjs'
import { capture } from './lib/evidence.mjs'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64')
const calls = { text: 0, search: 0, image: 0 }
const server = createServer(async (req, res) => {
  let body = ''
  for await (const chunk of req) body += chunk
  if (req.method === 'POST' && req.url === '/search') {
    calls.search += 1
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ResponseMetadata: { RequestId: 'wizard-search' }, Result: { LogId: 'log', WebResults: [{ Id: '1', Title: ' wizard ', Url: 'https://example.com', SiteName: '示例', Summary: '摘要', Snippet: '摘要', PublishTime: '2026-11-26', RankScore: 1, AuthInfoDes: '正常', Content: '' }] } }))
    return
  }
  if (req.method === 'POST' && req.url === '/v1/images/generations') {
    calls.image += 1
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ data: [{ b64_json: PNG.toString('base64') }] }))
    return
  }
  if (req.method === 'POST' && req.url === '/v1/chat/completions') {
    calls.text += 1
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] }))
    return
  }
  res.writeHead(404); res.end()
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
const port = server.address().port
const root = await mkdtemp(join(tmpdir(), 'moliu-provider-wizard-'))
const app = await electron.launch({ executablePath: resolve('node_modules/electron/dist/electron.exe'), args: ['.'], env: { ...process.env, MOLIU_USER_DATA_DIR: root } })
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(30_000)
  page.on('pageerror', (error) => console.error('renderer:error:', error.message))
  await page.waitForLoadState('domcontentloaded')
  await page.locator('.first-creation-modal').waitFor({ state: 'visible', timeout: 5_000 }).catch(() => {})
  const guide = page.getByRole('button', { name: /稍后再说|先随便看看/ }).first()
  if (await guide.isVisible().catch(() => false)) await guide.click()
  await page.getByRole('button', { name: '模型配置', exact: true }).click()
  const presets = page.getByRole('group', { name: '服务商' })
  await presets.getByRole('button', { name: '即梦（本机 CLI）', exact: true }).waitFor()
  if (await presets.getByRole('button').count() !== (await page.evaluate(() => window.moliu.providers.presets())).length) throw new Error('模型配置页面未显示完整供应商预设')
  await page.setViewportSize({ width: 1280, height: 1024 })
  await capture(page, { path: resolve('artifacts/provider-real-presets.png'), animations: 'disabled' })
  const saveButton = page.locator('.provider-editor').getByRole('button', { name: '测试并加密保存' })
  for (const [width, height] of [[1280, 1024], [960, 640]]) {
    await page.setViewportSize({ width, height })
    const saveGeometry = await saveButton.evaluate(el => { const rect = el.getBoundingClientRect(); return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, width: innerWidth, height: innerHeight } })
    if (saveGeometry.top < 0 || saveGeometry.bottom > saveGeometry.height || saveGeometry.left < 0 || saveGeometry.right > saveGeometry.width) throw new Error(`模型配置保存操作不在窗口内：${JSON.stringify(saveGeometry)}`)
  }
  await page.setViewportSize({ width: 1280, height: 1024 })
  const openaiPreset = page.getByRole('group', { name: '服务商' }).getByRole('button', { name: 'OpenAI', exact: true })
  await openaiPreset.click()
  if (await openaiPreset.getAttribute('aria-pressed') !== 'true') throw new Error('选择供应商预设后没有显示选中状态')
  // 场景向导入口已由模型配置页替代；沿用历史命令，逐项测试当前的配置流程。
  for (const item of [
    { name: '文本测试', kind: 'text', label: '文本', model: 'wizard-text', url: `http://127.0.0.1:${port}/v1` },
    { name: '搜索测试', kind: 'search', label: '搜索', model: 'web-search', url: `http://127.0.0.1:${port}/search` },
    { name: '生图测试', kind: 'image', label: '生图', model: 'wizard-image', url: `http://127.0.0.1:${port}/v1` }
  ]) {
    await page.getByRole('button', { name: '新增配置' }).click()
    const editor = page.locator('.provider-editor')
    await editor.getByLabel('显示名称').fill(item.name)
    await editor.getByLabel('接口地址').fill(item.url)
    await editor.getByLabel(/访问密钥/).fill(`wizard-${item.kind}-key`)
    await editor.getByRole('group', { name: '第 1 个模型的类型' }).getByRole('radio', { name: item.label, exact: true }).click()
    await editor.getByLabel('显示别名').fill(item.model)
    await editor.getByLabel('模型标识').fill(item.model)
    await editor.getByRole('button', { name: '测试并加密保存' }).click()
    await editor.getByRole('button', { name: '测试并加密保存', disabled: false }).waitFor({ timeout: 90_000 })
    const saved = await page.evaluate(async name => (await window.moliu.providers.list()).some(provider => provider.displayName === name && provider.hasApiKey), item.name)
    if (!saved) throw new Error(item.name + ' 未完成加密保存')
  }
  const selectedProvider = page.locator('.provider-select').filter({ hasText: '生图测试' })
  const labelInput = page.locator('.provider-editor').getByLabel('显示名称')
  await selectedProvider.click()
  await labelInput.fill('尚未保存的名称')
  await selectedProvider.click()
  if (await labelInput.inputValue() !== '尚未保存的名称') throw new Error('重复点击当前供应商不应清空未保存的名称')
  await page.getByRole('button', { name: '新增配置' }).click()
  await page.getByRole('dialog', { name: '有未保存的修改' }).getByRole('button', { name: '取消', exact: true }).click()
  if (await labelInput.inputValue() !== '尚未保存的名称') throw new Error('取消新增后，连接修改应保留')
  const providers = await page.evaluate(async () => (await window.moliu.providers.list()).map((provider) => ({ name: provider.displayName, kinds: provider.models.map((model) => model.kind) })))
  if (providers.length !== 3 || Object.values(calls).some(count => count < 1)) throw new Error(`三个连接应均被测试并保存：${JSON.stringify({ providers, calls })}`)
  await capture(page, { path: resolve('artifacts/journey-2026-11-26/provider-wizard.png'), animations: 'disabled' })
  console.log('Provider configuration smoke passed:', JSON.stringify(providers))
} finally {
  await app.close().catch(() => {})
  await new Promise((done) => server.close(done))
  if (!root.startsWith(join(tmpdir(), 'moliu-provider-wizard-'))) throw new Error('Refusing to clean unexpected directory')
  await rm(root, { recursive: true, force: true })
}

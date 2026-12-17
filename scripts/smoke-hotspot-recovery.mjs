import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { electron } from './lib/electron-test.mjs'

const titles = ['周末夜间地铁延时运营', '社区公园入园预约', '雨天公交中途临停']
const headlines = titles.map((title, index) => ({
  id: 'local-hot-' + index, title, desc: '本地来源摘要 ' + index + '，具体细节待核对。',
  hot: 1000 - index, url: 'https://example.com/fixture-' + index
}))
const requests = []
const judge = (index, fit, reason) => ({ index, fit, reason, angle: '仅以模拟来源为例' })
const modelServer = createServer(async (req, res) => {
  try {
    assert.equal(req.url, '/v1/chat/completions')
    assert.equal(req.headers.authorization, 'Bearer local-hotspot-fixture')
    let body = ''
    for await (const chunk of req) body += chunk
    const input = JSON.parse(body)
    const value = input.messages.at(-1).content
    let content = 'OK'
    if (value.includes('<热搜列表>')) {
      requests.push({
        titles: [...value.matchAll(/<标题>(.*?)<\/标题>/g)].map(match => match[1]),
        metadata: value.includes('<来源>') && value.includes('<排名>') && value.includes('<来源摘要>本地来源摘要'),
        urlSent: value.includes('https://example.com/fixture-'),
        streamed: input.stream === true
      })
      if (requests.length === 1) {
        content = '筛选草案：\n```json\n' + JSON.stringify([
          judge('1', '高', '首轮合法判断需保留'),
          judge(3, '不确定', '这条评分不符合约定')
        ]) + '\n```\n仅供人工核对。'
      } else if (requests.length === 2) {
        content = JSON.stringify({ results: [judge(1, '中', '补评公园'), judge(2, '低', '补评雨天公交')] })
      } else {
        content = '未输出约定的结果结构。'
      }
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      model: 'hotspot-smoke', choices: [{ message: { content }, finish_reason: 'stop' }]
    }))
  } catch (error) {
    res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: String(error) } }))
  }
})
await new Promise(done => modelServer.listen(0, '127.0.0.1', done))
const port = modelServer.address().port
const root = await mkdtemp(join(tmpdir(), 'moliu-hotspot-recovery-'))
const out = resolve(process.env.MOLIU_HOTSPOT_EVIDENCE_DIR ?? 'artifacts/hotspot-recovery')
await mkdir(out, { recursive: true })
const exe = process.env.MOLIU_EXECUTABLE ?? resolve('node_modules/electron/dist',
  process.platform === 'win32' ? 'electron.exe' : process.platform === 'darwin' ? 'Electron.app/Contents/MacOS/Electron' : 'electron')
let app
try {
  app = await electron.launch({
    executablePath: exe,
    args: process.env.MOLIU_EXECUTABLE ? [] : ['.'],
    env: { ...process.env, MOLIU_USER_DATA_DIR: join(root, 'profile') }
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  // 只给本机假模型开放网络；内置热榜收到固定资料，不调用真实站点。
  await app.evaluate((_electron, { port: modelPort, headlines: records }) => {
    const old = globalThis.fetch
    globalThis.fetch = (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input.url ?? input.href)
      if (url.hostname === '127.0.0.1' && url.port === String(modelPort)) return old(input, init)
      if (url.hostname === '127.0.0.1' && url.pathname === '/all') {
        return Promise.resolve(Response.json({ code: 200, count: 1, routes: [{ path: '/zhihu', name: 'zhihu' }] }))
      }
      if (url.hostname === '127.0.0.1' && url.pathname === '/zhihu') {
        return Promise.resolve(Response.json({ code: 200, title: '本地模拟榜单', subtitle: '本地模拟', updateTime: '2026-12-16T10:00:00.000Z', data: records }))
      }
      return Promise.reject(new Error('桌面热点验收禁止访问外部站点'))
    }
  }, { port, headlines })
  await page.waitForLoadState('domcontentloaded')
  const b = (name, scope = page) => scope.getByRole('button', { name, exact: true }).first()
  const nav = name => b(name, page.locator('.sidebar')).click()
  const capture = name => page.screenshot({ path: join(out, name + '.png'), animations: 'disabled' })
  await b('稍后再说').click({ timeout: 6000 }).catch(() => {})
  await nav('模型配置')
  await b('新增配置').click()
  await page.getByLabel('显示名称').fill('热点本地模拟供应商')
  await page.getByLabel('接口地址').fill(`http://127.0.0.1:${port}/v1`)
  await page.locator('input[name=apiKey]').fill('local-hotspot-fixture')
  await page.getByLabel('显示别名').fill('热点模拟文本模型')
  await page.getByLabel('模型标识').fill('hotspot-smoke')
  await b('测试并加密保存').click()
  await page.getByText(/供应商配置已加密保存/).waitFor()
  await nav('账号定位')
  await b('新建账号').click()
  await page.locator('[name=wizardAnswer]').fill('模拟出行观察')
  await b('保存并继续').click()
  await b('生成结果').click()
  await b('手动填写字段').click()
  await page.getByLabel('目标受众内容').fill('需要查证通勤信息的居民')
  await b('保存并锁定').click()
  await b('查看 模拟出行观察').click()
  await b('找热点').click()

  await page.locator('.hotspot-feed ol').waitFor()
  assert.equal(await page.locator('.hotspot-feed ol li').count(), 3)
  await b('智能筛选', page.locator('.hotspot-hero-actions')).click()
  await page.getByText('已选 3 条，计划 1 组请求').waitFor()
  await capture('01-screening-config')
  await b('开始筛选').click()
  await page.getByRole('heading', { name: '未评估 · 2 条' }).waitFor()
  assert.equal(requests.length, 1, '没有自动重发模型请求')
  assert.deepEqual(requests[0], { titles, metadata: true, urlSent: false, streamed: false })
  assert.equal(await page.locator('.filter-assessment-row').count(), 1)
  assert.equal(await page.getByText('首轮合法判断需保留').count(), 1)
  await page.getByText('未返回这条判断', { exact: true }).waitFor()
  await page.getByText('评分或理由不符合要求', { exact: true }).waitFor()
  await capture('02-partial-screening')

  const pool = page.locator('.hotspot-unassessed')
  const link = pool.locator('li').filter({ hasText: titles[1] }).first()
  await b('手动收藏', link).click()
  await b('已收藏', link).waitFor()
  const readFavorites = () => page.evaluate(() => window.moliu.hotspots.listFavorites(true))
  const manual = await readFavorites()
  assert.equal(manual.length, 1)
  assert.equal(manual[0].hotItem.title, titles[1])
  assert(manual[0].accountId, '沿用筛选的账号')
  await capture('03-manual-favorite')

  await b('只补评未评估热点').click()
  await page.getByRole('heading', { name: '补评 2 条未评估热点？' }).waitFor()
  assert.equal(requests.length, 1, '用户确认前不提交补评')
  await b('开始补评').click()
  await page.getByText('补评雨天公交', { exact: true }).waitFor()
  assert.equal(requests.length, 2)
  assert.deepEqual(requests[1].titles, titles.slice(1))
  assert.equal(await page.locator('.filter-assessment-row').count(), 3)
  assert.equal(await page.getByText('首轮合法判断需保留').count(), 1)
  assert.equal((await readFavorites())[0].id, manual[0].id)
  await capture('04-completed-retry')

  await b('重新筛选').click()
  await b('开始筛选').click()
  await page.getByRole('heading', { name: '未评估 · 3 条' }).waitFor()
  assert.equal(requests.length, 3, '格式全坏仍不自动重试')
  assert.equal(await page.locator('.filter-assessment-row').count(), 0)
  assert.equal(await page.getByText('未取得符合格式的结果', { exact: true }).count(), 3)
  assert.equal(await page.getByText(/明确标记为拒绝或过滤/).count(), 0, '不自行判断为拒绝')
  assert(await b('采纳全部高契合').isDisabled())
  await capture('05-unusable-response')

  const window = await app.browserWindow(page)
  await window.evaluate(w => w.setContentSize(960, 740))
  await page.waitForFunction(() => innerWidth <= 1000)
  assert(await page.locator('.hotspot-unassessed').evaluate(el => el.scrollWidth <= el.clientWidth + 1), '窄窗口部分结果不横向溢出')
  await capture('06-narrow-recovery')
  await b('查看上一组可用结果').click()
  assert.equal(await page.locator('.filter-assessment-row').count(), 3)
  assert.equal(await page.getByText('首轮合法判断需保留').count(), 1)
  assert.equal((await readFavorites())[0].id, manual[0].id)
  const tasks = (await page.evaluate(() => window.moliu.generation.list(20))).filter(task => task.domain === 'hotspot-filter')
  assert.deepEqual(tasks.map(task => task.status).sort(), ['failed', 'partial', 'succeeded'])
  await capture('07-prior-results-retained')
  assert.deepEqual(errors, [])
  await writeFile(join(out, 'checks.json'), JSON.stringify({
    ok: true, fixtureOnly: true, requests, oneManualFavorite: manual.length === 1,
    statuses: tasks.map(task => task.status), rendererErrors: errors
  }, null, 2))
  console.log('Hotspot recovery desktop smoke passed (local fixtures only)')
} finally {
  await app?.close()
  modelServer.closeAllConnections()
  await new Promise(done => modelServer.close(done))
}

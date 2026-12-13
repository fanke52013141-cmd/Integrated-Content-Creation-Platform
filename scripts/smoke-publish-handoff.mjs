import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { electron } from './lib/electron-test.mjs'
import { capture } from './lib/evidence.mjs'

// 只在隔离目录和本机模拟接口内验收。不能只检查选中项，必须核对真正发出的 HTML。
const root = await mkdtemp(join(tmpdir(), 'moliu-handoff-'))
const output = resolve(process.env.MOLIU_HANDOFF_EVIDENCE || 'artifacts/publish-handoff')
const requests = []
const server = createServer(async (req, res) => {
  if (req.url?.startsWith('/cgi-bin/token')) return res.end(JSON.stringify({ access_token: 'local-test' }))
  if (req.url?.startsWith('/cgi-bin/draft/add')) {
    let body = ''
    req.setEncoding('utf8')
    for await (const chunk of req) body += chunk
    requests.push(JSON.parse(body).articles[0])
    return res.end(JSON.stringify({ media_id: 'local-draft' }))
  }
  res.writeHead(404).end()
})
let app, page
const errors = []
try {
  await mkdir(output, { recursive: true })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  app = await electron.launch({
    executablePath: resolve(process.env.MOLIU_EXECUTABLE || 'node_modules/electron/dist/electron.exe'),
    args: process.env.MOLIU_EXECUTABLE ? [] : ['.'],
    env: { ...process.env, MOLIU_USER_DATA_DIR: root, MOLIU_WECHAT_API_BASE: `http://127.0.0.1:${server.address().port}` }
  })
  page = await app.firstWindow()
  page.on('pageerror', err => errors.push(err.message))
  page.setDefaultTimeout(15_000)
  await page.waitForLoadState('domcontentloaded')
  const seed = await page.evaluate(async () => {
    localStorage.setItem('moliu:first-creation-guide:v1', 'done')
    const { articles, publishing, layouts } = window.moliu
    await publishing.saveWechatChannel({ appId: 'wx-local-handoff', appSecret: 'fake-value', enabled: true })
    const account = await window.moliu.accounts.save({ fields: [{ id: crypto.randomUUID(), name: '账号名称', value: '排版验收', isDefault: true }],
      wizardAnswers: [], status: 'locked', source: 'manual' })
    const create = (title, extra = '') => articles.save({ accountId: account.id, materialIds: [], manualOutline: '', status: 'draft', source: 'manual', rawMarkdown: `# ${title}\n\n## 报名材料\n\n携带身份证与准考证，核对准考证上的地址。${extra}` })
    const other = await create('另一篇文章', '\n\n| 岗位 | 人数 |\n| --- | --- |\n| 综合岗 | 12 | 仅限应届 |')
    const foreign = await layouts.create({ articleId: other.id, platform: 'wechat' })
    const article = await create('公考报名须知')
    const articleId = article.id
    const web = await layouts.create({ articleId, platform: 'web' })
    const first = await layouts.create({ articleId, platform: 'wechat', themeId: 'tech-blue',
      styleConfig: { brandHeaderText: '科技蓝 · 考前提醒', brandFooterText: '蓝稿专属页脚：带齐证件' } })
    const second = await layouts.create({ articleId, platform: 'wechat', themeId: 'forest',
      styleConfig: { brandHeaderText: '森林绿 · 报名公告', brandFooterText: '绿稿专属页脚：扫码进群' } })
    // 模拟已有另一版的发布表单，不能让它把本次指定稿件覆盖掉。
    await publishing.saveForm({ articleId, layoutId: second.id, appId: 'wx-local-handoff',
      author: '本地测试', digest: '', coverAssetId: '', thumbMediaId: 'thumb-local', contentSourceUrl: '' })
    return { articleId, articleVersionId: article.currentVersionId, first: first.id, second: second.id,
      web: web.id, other: foreign.id, firstHtml: first.html }
  })
  const snap = name => capture(page, { path: join(output, name + '.png') })
  const button = name => page.getByRole('button', { name, exact: true })
  const push = page.locator('#publish-preflight > footer').getByRole('button', { name: '推送草稿箱', exact: true })
  const pick = button('排版稿')
  const view = page.locator('.delivery-preview')
  const preview = async (id, footer) => {
    await page.waitForFunction(expected => new URLSearchParams(location.hash.split('?')[1]).get('layoutId') === expected, id)
    const params = new URLSearchParams(page.url().split('#')[1].split('?')[1])
    assert.equal(params.get('articleId'), seed.articleId)
    assert.equal(params.get('articleVersionId'), seed.articleVersionId)
    await view.getByText('查看正文排版', { exact: true }).waitFor()
    if (!await view.locator('details').evaluate(el => el.open)) await view.locator('summary').click()
    await view.locator('.layout-preview-body').getByText(footer, { exact: false }).first().waitFor()
    assert.ok((await pick.innerText()).includes(id.slice(0, 8).toUpperCase()))
  }
  const first = () => preview(seed.first, '蓝稿专属页脚')
  const second = () => preview(seed.second, '绿稿专属页脚')
  const go = params => page.evaluate(values => { location.hash = '/publishing?' + new URLSearchParams(values) }, params)
  const route = { articleId: seed.articleId, articleVersionId: seed.articleVersionId, layoutId: seed.first }

  await page.reload({ waitUntil: 'domcontentloaded' })
  await button('文章排版').click()
  await page.locator('iframe[title="公众号实时预览"]').waitFor()
  assert.equal(await button('去发布').count(), 0, '不能把实时预览下方的旧稿冒充预览交付')
  await page.locator('.layout-version-item').filter({ hasText: '科技蓝' }).click()
  await page.frameLocator('iframe[title="公众号排版预览"]').getByText('蓝稿专属页脚', { exact: false }).first().waitFor()
  await snap('01-选中的蓝稿')
  await button('去发布').click()
  await first()
  await snap('02-蓝稿交付预览')
  await pick.click()
  const options = await page.getByRole('option').allInnerTexts()
  assert.ok(options.some(text => text.includes('科技蓝') && text.includes('正文 V1')))
  assert.ok(options.some(text => text.includes(seed.second.slice(0, 8).toUpperCase()) && text.includes('正文 V1')))
  assert.equal(new Set(options).size, options.length)
  await snap('03-可区分的稿件')
  await page.getByRole('option').filter({ hasText: seed.second.slice(0, 8).toUpperCase() }).click()
  await second()
  await page.goBack()
  await first()
  await page.goForward()
  await second()
  await page.goBack()
  await first()
  await page.reload({ waitUntil: 'domcontentloaded' })
  await first()
  await button('小红书').click()
  await page.locator('.card-workspace:visible').waitFor()
  await button('公众号长文').click()
  await first()
  await push.click()
  await page.locator('.publication-row').filter({ hasText: '公考报名须知' }).waitFor()
  const [record] = await page.evaluate(() => window.moliu.publishing.list())
  assert.equal(record.status, 'draft')
  assert.equal(record.layoutId, seed.first)
  assert.equal(record.articleVersionId, seed.articleVersionId)
  assert.equal(record.snapshot.input.layoutId, seed.first)
  assert.equal(record.snapshot.html, seed.firstHtml)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].content, seed.firstHtml)
  assert.doesNotMatch(requests[0].content, /绿稿专属页脚/)
  assert.match(requests[0].content, /蓝稿专属页脚/)
  await first()
  await snap('04-本机模拟交付成功')
  await writeFile(join(output, 'mock-delivery.json'), JSON.stringify({ route, options, layoutId: record.layoutId,
    articleVersionId: record.articleVersionId, snapshotMatchesRequest: record.snapshot.html === requests[0].content, body: requests[0].content }, null, 2))

  // 侧栏入口和直达按钮都必须带上同一份稿件。
  await button('文章排版').click()
  await page.locator('iframe[title="公众号实时预览"]').waitFor()
  await page.locator('.layout-version-item').filter({ hasText: '科技蓝' }).click()
  await page.frameLocator('iframe[title="公众号排版预览"]').getByText('蓝稿专属页脚', { exact: false }).first().waitFor()
  await button('发布管理').click()
  await first()
  for (const [patch, reason] of [[{ layoutId: seed.web }, '不是公众号稿'], [{ layoutId: seed.other }, '不属于当前文章'],
    [{ articleVersionId: 'wrong-version' }, '正文版本不符'], [{ layoutId: 'missing' }, '已删除']]) {
    await go({ ...route, ...patch })
    await page.locator('#publish-preflight').getByRole('alert').filter({ hasText: reason }).waitFor()
    assert.equal(await view.count(), 0)
    assert.ok(await push.isDisabled())
  }
  await snap('05-失效目标拦截')
  // 结构降级提示应在重新打开的交付页可见，且不能混入正文或串到下一份稿件。
  await pick.click()
  await page.getByRole('option').filter({ hasText: '另一篇文章' }).click()
  const warning = page.locator('#publish-preflight .inline-alert').filter({ hasText: '已按原文显示' })
  await warning.waitFor()
  await page.reload({ waitUntil: 'domcontentloaded' })
  await warning.waitFor()
  await view.locator('summary').click()
  const rawTable = await view.locator('.layout-preview-body').innerText()
  assert.match(rawTable, /仅限应届/)
  assert.doesNotMatch(rawTable, /已按原文显示/)
  await snap('05b-交付保留表格提醒')
  await pick.click()
  await page.getByRole('option').filter({ hasText: '科技蓝' }).click()
  await first()
  assert.equal(await warning.count(), 0)
  assert.equal(await page.locator('#publish-preflight').getByRole('alert').count(), 0)
  await go({ articleId: seed.articleId })
  await second()
  await page.evaluate(async id => {
    const article = await window.moliu.articles.get(id)
    await window.moliu.articles.save({ ...article, rawMarkdown: article.rawMarkdown + '\n\n正文已更新。', source: 'manual' })
    await window.moliu.layouts.create({ articleId: id, platform: 'wechat', themeId: 'editorial' })
  }, seed.articleId)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await second()
  await view.getByText(/仅可预览，不能推送/).waitFor()
  await view.getByText(/使用正文第 1 版/).waitFor()
  assert.ok(await page.locator('input[name="publishTitle"]').isDisabled())
  assert.ok(await push.isDisabled())
  await snap('06-旧正文提示')
  await page.evaluate(id => window.moliu.layouts.remove(id), seed.second)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('#publish-preflight').getByRole('alert').filter({ hasText: '已删除' }).waitFor()
  assert.equal(await view.count(), 0)
  assert.ok(await push.isDisabled())
  assert.equal(requests.length, 1)
  assert.deepEqual(errors, [])
  console.log('Publish handoff passed: UI, tabs, history, reload, legacy URL, exact mock payload, stale, deleted, platform and version guards', route)
} catch (error) {
  if (page && !page.isClosed()) {
    await page.screenshot({ path: join(output, 'error.png'), animations: 'disabled', timeout: 5000 }).catch(() => {})
    console.error(page.url(), await page.locator('body').innerText(), errors)
  }
  throw error
} finally {
  if (app) await app.close()
  await new Promise(done => server.close(done))
  assert.ok(root.startsWith(join(tmpdir(), 'moliu-handoff-')))
  await rm(root, { recursive: true, force: true })
}

import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { electron } from './lib/electron-test.mjs'

const root = await mkdtemp(join(tmpdir(), 'moliu-cards-smoke-'))
let submitted
let loseResponse = false
const requests = []
const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname
  requests.push(path)
  if (path === '/cgi-bin/token') return response.end(JSON.stringify({ access_token: 'test-token' }))
  if (path === '/cgi-bin/material/add_material') {
    for await (const _chunk of request) { /* Consume the upload. */ }
    return response.end(JSON.stringify({ media_id: `image-${requests.length}` }))
  }
  if (path === '/cgi-bin/draft/add') {
    let body = ''
    for await (const chunk of request) body += chunk
    submitted = JSON.parse(body)
    if (loseResponse) return request.socket.destroy()
    return response.end(JSON.stringify({ media_id: 'test-draft' }))
  }
  response.statusCode = 404
  response.end()
})
await new Promise(done => server.listen(0, '127.0.0.1', done))
let app
try {
  app = await electron.launch({
    executablePath: resolve(process.env.MOLIU_SMOKE_ELECTRON || (process.platform === 'win32' ? 'node_modules/electron/dist/electron.exe' : 'node_modules/electron/dist/electron')),
    args: ['.'],
    env: { ...process.env, MOLIU_USER_DATA_DIR: root, MOLIU_WECHAT_API_BASE: `http://127.0.0.1:${server.address().port}` }
  })
  await app.evaluate(({ dialog, shell }, output) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [output] })
    shell.openPath = async () => ''
  }, root)
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.getByRole('button', { name: '稍后再说' }).first().click({ timeout: 4000 }).catch(() => {})
  await page.getByRole('button', { name: '发布管理', exact: true }).click()
  const menu = page.locator('.page-intro').getByRole('group', { name: '发布形式' })
  await menu.getByRole('button', { name: '小红书', exact: true }).click()
  await page.getByRole('heading', { name: '发布管理', exact: true, level: 1 }).waitFor()
  await menu.getByRole('button', { name: '小红书', pressed: true }).waitFor()
  assert.equal(await menu.getByRole('button', { name: '小红书' }).getAttribute('aria-pressed'), 'true')
  assert.equal(await page.locator('.sidebar').getByRole('button', { name: /公众号长文|小绿书|小红书/ }).count(), 0)
  const gallery = page.getByRole('region', { name: '小红书图片预览' })
  await gallery.waitFor()
  const editor = page.getByRole('region', { name: '图文卡片编辑' })
  assert.equal(await editor.count(), 0)
  await gallery.getByRole('button', { name: '编辑卡片', exact: true }).click()
  await editor.waitFor()
  await gallery.getByRole('button', { name: '收起卡片编辑' }).click()
  await editor.waitFor({ state: 'detached' })
  await menu.getByRole('button', { name: '小绿书' }).click()
  await page.getByRole('heading', { name: '小绿书', exact: true, level: 3 }).waitFor()
  const workspace = page.locator('.card-workspace')
  const builder = workspace.getByRole('region', { name: '从文章制作多页图文' })
  await builder.waitFor()
  assert.equal(await builder.getByRole('radio', { name: /原文分页/ }).isChecked(), true)
  assert.equal(await builder.getByRole('combobox', { name: '生成模型', exact: true }).count(), 0)
  await builder.getByRole('radio', { name: /AI 提炼要点/ }).check()
  if (!await workspace.getByRole('textbox', { name: '组名' }).count()) await workspace.getByRole('button', { name: '编辑卡片', exact: true }).click()
  for (const label of ['卡片组', '切入点', '生成模型', '组名']) {
    const field = workspace.getByRole(label === '组名' ? 'textbox' : 'combobox', { name: label, exact: true })
    await field.waitFor()
    assert.equal(await field.evaluate(el => el.offsetHeight), 36, label + '应使用标准单行控件高度')
  }
  await menu.getByRole('button', { name: '公众号长文' }).click()
  await page.getByRole('navigation', { name: '公众号交付步骤' }).waitFor()
  await menu.getByRole('button', { name: '小红书' }).click()
  await gallery.waitFor()
  const columns = page.locator('.card-workspace-columns')
  const mainWindow = await app.browserWindow(page)
  await mainWindow.evaluate(win => win.setContentSize(1500, 850))
  await page.waitForFunction(() => document.querySelector('.card-workspace')?.clientWidth > 1040)
  assert.equal(await columns.evaluate(element => getComputedStyle(element).gridTemplateColumns.split(' ').length), 2)
  await mainWindow.evaluate(win => win.setContentSize(1040, 750))
  await page.waitForFunction(() => document.querySelector('.card-workspace')?.clientWidth < 1000)
  assert.equal(await columns.evaluate(element => getComputedStyle(element).gridTemplateColumns.split(' ').length), 1)

  const results = await page.evaluate(async () => {
    const api = window.moliu.publishCards
    const pages = [
      { id: crypto.randomUUID(), type: 'cover', title: 'AI 实操', text: '从一个例子开始' },
      { id: crypto.randomUUID(), type: 'steps', title: '操作步骤', text: '选中文章，再核对每段出处' }
    ]
    const draft = await api.previewImport(JSON.stringify({
      title: '外部导入图文', pages,
      forms: {
        xiaohongshu: { title: '小红书标题', body: '笔记正文', topics: '#AI', digest: '', pageIds: [pages[1].id, pages[0].id] },
        'wechat-newspic': { title: '小绿书标题', body: '', topics: '', digest: '摘要' }
      }
    }))
    const saved = await api.save(draft)
    const exported = await api.deliver({ id: saved.id, updatedAt: saved.updatedAt, platform: 'xiaohongshu', action: 'export' })
    await window.moliu.publishing.saveWechatChannel({ enabled: true, appId: 'wx-test', appSecret: 'test-secret' })
    await window.moliu.publishing.testWechatChannel()
    const pushed = await api.deliver({ id: exported.id, updatedAt: exported.updatedAt, platform: 'wechat-newspic', action: 'push', appId: 'wx-test' })
    return { exported: exported.deliveries[0], pushed: pushed.deliveries[0], group: pushed }
  })
  assert.equal(results.group.source, undefined)
  assert.equal(results.exported.status, 'exported')
  assert.equal(results.pushed.status, 'pushed')
  assert.equal(results.pushed.reference, 'test-draft')
  assert.deepEqual(results.exported.pageIds, [...results.pushed.pageIds].reverse())
  assert.equal(submitted.articles[0].title, '小绿书标题')
  assert.equal(submitted.articles[0].article_type, 'newspic')
  assert.equal(submitted.articles[0].image_info.image_list.length, 2)
  assert.deepEqual((await readdir(results.exported.reference)).sort(), ['01.png', '02.png', '发布信息.json', '发布文案.txt'].sort())
  const image = await readFile(join(results.exported.reference, '01.png'))
  assert.equal(image.readUInt32BE(16), 1080)
  assert.equal(image.readUInt32BE(20), 1440)
  await app.evaluate(({ dialog }, manifest) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [manifest] })
  }, join(results.exported.reference, '发布信息.json'))
  const imported = await page.evaluate(() => window.moliu.publishCards.importPackage())
  assert.equal(imported.updatedAt, '')
  assert.equal(imported.pages.length, 2)
  assert.equal(imported.forms.xiaohongshu.body, '笔记正文')
  assert.equal(imported.source, undefined)

  await page.reload()
  await page.locator('.sidebar').getByRole('button', { name: '发布管理', exact: true }).click()
  await menu.getByRole('button', { name: '小红书', exact: true }).click()
  await gallery.locator('figure').nth(1).waitFor()
  assert.equal(await gallery.locator('iframe').first().getAttribute('title'), '操作步骤')
  const previewWidths = await gallery.locator('figure').first().evaluate(figure => ({
    frame: figure.querySelector('iframe').getBoundingClientRect().width,
    container: figure.querySelector('.publish-card-preview').getBoundingClientRect().width
  }))
  assert.ok(Math.abs(previewWidths.frame - previewWidths.container) < 1)
  const publishingFields = page.getByRole('complementary', { name: '发布设置' })
  assert.equal(await publishingFields.getByRole('textbox', { name: /标题/ }).inputValue(), '小红书标题')

  loseResponse = true
  const pending = await page.evaluate(async ({ id, updatedAt }) => {
    const api = window.moliu.publishCards
    await api.deliver({ id, updatedAt, platform: 'wechat-newspic', action: 'push', appId: 'wx-test' }).catch(() => {})
    const group = (await api.list()).find(item => item.id === id)
    const count = group.deliveries.length
    await api.deliver({ id, updatedAt: group.updatedAt, platform: 'wechat-newspic', action: 'push', appId: 'wx-test' }).catch(() => {})
    const fresh = (await api.list()).find(item => item.id === id)
    return { status: group.deliveries[0].status, count, finalCount: fresh.deliveries.length }
  }, results.group)
  assert.equal(pending.status, 'unknown')
  assert.equal(pending.count, pending.finalCount)
  console.log('图文发布冒烟通过：外部草稿导入、1080×1440 导出、双平台独立页序、微信推送与结果待核对')
} finally {
  await app?.close()
  await new Promise(done => server.close(done))
  if (resolve(root, '..') === resolve(tmpdir())) await rm(root, { recursive: true, force: true })
}

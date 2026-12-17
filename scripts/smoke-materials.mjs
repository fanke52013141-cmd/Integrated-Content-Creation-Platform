import { createServer } from 'node:http'
import { mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { electron } from './lib/electron-test.mjs'
import { capture } from './lib/evidence.mjs'

const server = createServer(async (request, response) => {
  if (request.method === 'GET' && request.url === '/reference.jpg') {
    response.writeHead(204).end()
    return
  }
  if (request.method !== 'POST' || request.url !== '/search') {
    response.writeHead(404).end()
    return
  }
  let body = ''
  for await (const chunk of request) body += chunk
  const payload = JSON.parse(body)
  response.setHeader('Content-Type', 'application/json')
  if (payload.SearchType === 'image') {
    response.end(JSON.stringify({
      ResponseMetadata: { RequestId: 'image-request' },
      Result: { LogId: 'image-log', ImageResults: [{
        Id: 'image-1', Title: 'AI 工作流插图参考', Url: 'https://example.com/image-source', SiteName: '素材示例站',
        Image: { Url: `http://127.0.0.1:${server.address().port}/reference.jpg`, Width: 1200, Height: 800, Shape: '横长方形', Watermark: '1' }
      }] }
    }))
    return
  }
  response.end(JSON.stringify({
    ResponseMetadata: { RequestId: 'web-request' },
    Result: { LogId: 'web-log', WebResults: [{
      Id: 'web-1', Title: 'AI Agent 在企业工作流中的实践', Url: 'https://example.com/agent', SiteName: '研究示例站',
      Summary: '企业采用 AI Agent 时，应先梳理业务流程、数据边界与人工复核节点。', Snippet: '短摘要',
      PublishTime: '2026-07-28T00:00:00+08:00', RankScore: 0.91, AuthInfoDes: '正常权威', Content: '这段全文不得进入素材库。'
    }] }
  }))
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const address = server.address()
if (!address || typeof address === 'string') throw new Error('Mock material server did not start')

const executablePath = process.env.MOLIU_EXECUTABLE ? resolve(process.env.MOLIU_EXECUTABLE) : resolve('node_modules/electron/dist/electron.exe')
const applicationArgs = process.env.MOLIU_EXECUTABLE ? [] : ['.']
const artifactDir = resolve('artifacts')
const smokeRoot = resolve(tmpdir(), 'moliu-material-smoke')
const userDataDir = resolve(smokeRoot, String(Date.now()))
await mkdir(artifactDir, { recursive: true })
await mkdir(userDataDir, { recursive: true })

const application = await electron.launch({
  executablePath,
  args: applicationArgs,
  env: {
    ...process.env,
    MOLIU_USER_DATA_DIR: userDataDir,
    MOLIU_DOUBAO_SEARCH_ENDPOINT: `http://127.0.0.1:${address.port}/search`
  }
})

try {
  const window = await application.firstWindow()
  // 整轮冒烟接连启动多个 Electron，系统负载高时默认 30s 会偶发超时：放宽到 60s
  window.setDefaultTimeout(60_000)
  window.on('pageerror', (error) => console.error(`renderer:error: ${error.message}`))
  await window.waitForLoadState('domcontentloaded')
  await window.evaluate(async () => {
    localStorage.setItem('moliu:first-creation-guide:v1', 'done')
    await window.moliu.materials.addManual({ title: '未配置搜索的素材验收', summary: '一条用于核对已保存素材布局的记录。', sourceNote: '验收笔记' })
  })
  await window.reload({ waitUntil: 'domcontentloaded' })
  await window.getByRole('button', { name: '素材库', exact: true }).click()
  await window.getByText('全网搜索服务尚未配置').waitFor()
  await window.getByRole('button', { name: '去配置密钥' }).waitFor()
  await window.setViewportSize({ width: 1280, height: 1024 })
  await window.getByText('未配置搜索的素材验收').first().waitFor()
  await capture(window, { path: resolve(artifactDir, 'material-unconfigured.png'), animations: 'disabled' })
  await window.getByRole('button', { name: '抓取网页正文' }).click()
  const urlDialog = window.getByRole('dialog', { name: '抓取网页正文入素材库' })
  const clipButton = urlDialog.getByRole('button', { name: '抓取并入库' })
  if (!(await clipButton.isDisabled())) throw new Error('空链接不应开始抓取')
  await urlDialog.getByLabel('网页链接（http / https）').fill('http://127.0.0.1/private')
  await clipButton.click()
  await window.getByText('出于安全限制，不允许抓取本机或内网地址').waitFor()
  if (process.env.MOLIU_SMOKE_LIVE_WEB === '1') {
    await urlDialog.getByLabel('网页链接（http / https）').fill('https://example.com/')
    await clipButton.click()
    await urlDialog.waitFor({ state: 'hidden' })
    const clipped = await window.evaluate(async () => (await window.moliu.materials.list()).find(item => item.sourceUrl === 'https://example.com/'))
    if (!clipped || clipped.title !== 'Example Domain' || !clipped.summary.includes('documentation examples')) throw new Error('公开网页正文没有成功抓取入库')
    await window.getByRole('button', { name: '搜索素材', exact: true }).click()
  } else await urlDialog.getByRole('button', { name: '取消' }).click()
  await window.getByRole('searchbox', { name: '搜索本地素材' }).fill('本地关键词')
  await window.getByRole('searchbox', { name: '搜索本地素材' }).press('Enter')
  await window.getByPlaceholder('筛选标题、摘要或来源').waitFor()
  if (await window.getByPlaceholder('筛选标题、摘要或来源').inputValue() !== '本地关键词') throw new Error('未配置搜索时本地搜索词没有传入素材列表')
  // 搜索已并入供应商体系：直接建一个「搜索」类型模型的供应商（端点指向本脚本 mock）。
  // 同时标记首启引导已完成：本冒烟不建文章（articles=0 会触发首页引导弹窗），
  // reload 后引导遮罩会盖住侧栏导航导致点击超时——真实用户完成过引导即等价于此标记。
  const relatedTopicId = await window.evaluate(async port => {
    localStorage.setItem('moliu:first-creation-guide:v1', 'done')
    await window.moliu.providers.save({
      id: 'doubao-search', displayName: '豆包搜索', protocol: 'openai-compatible',
      baseUrl: `http://127.0.0.1:${port}/search`, defaultModel: 'web-search', enabled: true, isRelay: false,
      capabilities: { chat: false, jsonMode: false, streaming: false, vision: false, image: false },
      models: [{ modelId: 'web-search', displayName: '豆包搜索', kind: 'search', reasoningVariants: [], isDefault: true, enabled: true }],
      apiKey: 'material-smoke-key'
    })
    const topic = await window.moliu.topics.save({ seedKeyword: '素材关联验收', accountIds: [], relatedHotIds: [], status: 'draft', source: 'manual', fields: { '选题主题': '素材关联验收' } })
    return topic.id
  }, address.port)

  // 供应商保存绕过了 UI 的刷新链路：reload 重新拉 bootstrap，素材页横幅才会感知到搜索已配置
  await window.reload({ waitUntil: 'domcontentloaded' })
  await window.getByRole('button', { name: '素材库' }).first().click()
  await window.getByRole('heading', { name: '素材库' }).waitFor()
  await window.getByRole('button', { name: '搜索素材' }).waitFor()
  await window.getByRole('searchbox', { name: '搜索网页' }).fill('AI Agent 工作流')
  await window.getByRole('button', { name: '开始搜索' }).click()
  await window.getByText('AI Agent 在企业工作流中的实践').waitFor()
  await window.getByRole('button', { name: '加入素材' }).click()
  await window.getByRole('button', { name: '已入库' }).first().waitFor()

  await window.getByRole('button', { name: '图片', exact: true }).click()
  await window.getByRole('searchbox', { name: '搜索图片' }).fill('科技办公桌')
  await window.getByRole('button', { name: '开始搜索' }).click()
  await window.getByText('AI 工作流插图参考').waitFor()
  await window.locator('.image-material-result').getByRole('button', { name: '保存参考' }).first().click()
  await window.locator('.image-material-result').getByRole('button', { name: '已入库' }).first().waitFor()
  await capture(window, { path: resolve(artifactDir, 'material-search.png'), fullPage: false, animations: 'disabled' })

  await window.getByRole('button', { name: '导入文字 / 研究报告' }).click()
  const dialog = window.locator('.manual-material-dialog')
  await dialog.getByRole('button', { name: '加入素材库' }).click()
  await dialog.getByText('请填写标题').waitFor()
  await dialog.getByText('请填写摘要或摘录').waitFor()
  await dialog.getByLabel('标题').fill('访谈摘录')
  await dialog.getByLabel('摘要 / 摘录').fill('创作者应该先定义问题，再让 AI 帮助整理材料。')
  await dialog.getByLabel('来源链接（可选）').fill('javascript:alert(1)')
  await dialog.getByRole('button', { name: '加入素材库' }).click()
  await dialog.getByText('请填写有效的 http(s) URL').waitFor()
  await dialog.getByLabel('来源链接（可选）').fill('')
  await dialog.getByLabel('来源说明（可选）').fill('个人访谈整理')
  await dialog.getByRole('button', { name: '关联选题（可选）' }).click()
  await window.getByRole('option', { name: '素材关联验收' }).click()
  await dialog.getByRole('button', { name: '加入素材库' }).click()
  // 用持久状态断言，避免短暂 toast 在高负载下消失导致误报。
  await window.waitForFunction(async () => (await window.moliu.materials.list()).some(material => material.title === '访谈摘录'))
  const manualMaterial = await window.evaluate(async () => (await window.moliu.materials.list()).find(material => material.title === '访谈摘录'))
  if (manualMaterial?.sourceNote !== '个人访谈整理' || !manualMaterial.summary.includes('先定义问题') || manualMaterial.relatedTopicId !== relatedTopicId) throw new Error('文字素材摘要、来源说明或关联选题未保存')
  await window.getByRole('button', { name: /我的素材/ }).click()
  await window.getByText('访谈摘录').waitFor()
  if (await window.getByRole('button', { name: /导入文字|添加文字/ }).count() !== 1) throw new Error('文字素材导入入口应唯一')
  const moreFilters = window.locator('.material-filter-more')
  await moreFilters.locator('summary').click()
  await moreFilters.getByRole('button', { name: '加入时间' }).waitFor()
  if (await window.locator('.material-collection-toolbar').evaluate((el) => el.scrollWidth > el.clientWidth + 1)) throw new Error('展开素材筛选后工具栏越界')
  await moreFilters.locator('summary').click()
  await moreFilters.getByRole('button', { name: '加入时间' }).waitFor({ state: 'hidden' })
  await capture(window, { path: resolve(artifactDir, 'material-collection.png'), fullPage: false, animations: 'disabled' })

  // F17：素材堆到十几条时，写作处仍要能搜到并勾上第 11 条
  await window.evaluate(async () => {
    for (let index = 4; index <= 13; index += 1) {
      await window.moliu.materials.addManual({ title: `长列表素材 ${String(index).padStart(2, '0')}`, summary: `第 ${index} 条素材，用于验证长列表可检索。` })
    }
  })
  await window.getByRole('button', { name: '文章创作' }).first().click()
  await window.locator('.articles-page h1').waitFor()
  await window.getByRole('button', { name: '新建草稿' }).click()
  const picker = window.locator('.material-picker')
  const pickerSearch = picker.locator('input[name="materialPickerQuery"]')
  await pickerSearch.waitFor()
  if (await picker.locator('.material-picker-list label').count() <= 8) throw new Error('素材选择器没有展示全量素材')
  await pickerSearch.fill('长列表素材 11')
  await window.waitForFunction(() => document.querySelectorAll('.material-picker-list label').length === 1)
  if (await picker.locator('.material-picker-list label').count() !== 1) throw new Error('素材搜索没有收窄到 1 条')
  await picker.locator('.material-picker-list label').first().getByRole('checkbox').check()
  await picker.getByText('引用素材（已选 1）').waitFor()
  await pickerSearch.fill('')
  if (!(await picker.locator('.material-picker-list label').first().innerText()).includes('长列表素材 11')) throw new Error('已选素材没有置顶，长列表仍会选不到')
  await capture(window, { path: resolve(artifactDir, 'material-picker-long-list.png'), fullPage: false, animations: 'disabled' })

  // §10 任务 1 / F08：写到一半去素材库补两条素材再回来，手动框架和勾选都必须还在
  async function pickByTitle(title) {
    await pickerSearch.fill(title)
    const row = picker.locator('.material-picker-list label').filter({ hasText: title })
    await row.first().waitFor()
    if (await row.count() !== 1) throw new Error(`素材「${title}」搜不到唯一一条`)
    await row.first().getByRole('checkbox').check()
    await pickerSearch.fill('')
  }
  const OUTLINE = '开场：创作者卡在选题，不是不会写\n中段：三条可复用的判断'
  const outlineField = window.locator('textarea[name="manualOutline"]')
  await outlineField.fill(OUTLINE)
  await pickByTitle('访谈摘录')
  await pickByTitle('长列表素材 06')
  await picker.getByText('引用素材（已选 3）').waitFor()

  if (await window.getByRole('button', { name: '关闭新建草稿', exact: true }).isVisible()) await window.getByRole('button', { name: '关闭新建草稿', exact: true }).click()
  await window.getByRole('button', { name: '素材库', exact: true }).click()
  for (const title of ['中途补的素材甲', '中途补的素材乙']) {
    await window.getByRole('button', { name: '导入文字 / 研究报告' }).click()
    const dialog = window.locator('.manual-material-dialog')
    await dialog.getByLabel('标题').fill(title)
    await dialog.getByLabel('摘要 / 摘录').fill(`${title}：用于验证跨页保留勾选。`)
    await dialog.getByRole('button', { name: '加入素材库' }).click()
    await window.getByText(title).first().waitFor()
  }

  await window.getByRole('button', { name: '文章创作', exact: true }).click()
  await window.locator('.articles-page h1').waitFor()
  await window.getByRole('button', { name: '新建草稿' }).click()
  if (await outlineField.inputValue() !== OUTLINE) throw new Error('去素材库转一圈，手动框架丢了')
  await picker.getByText('引用素材（已选 3）').waitFor()
  for (const title of ['访谈摘录', '长列表素材 06']) {
    await pickerSearch.fill(title)
    const box = picker.locator('.material-picker-list label').filter({ hasText: title }).first().getByRole('checkbox')
    if (!(await box.isChecked())) throw new Error(`回到文章页后「${title}」的勾选没有保持`)
    await pickerSearch.fill('')
  }
  await capture(window, { path: resolve(artifactDir, 'material-selection-preserved.png'), fullPage: false, animations: 'disabled' })

  // 勾选可以跨页保留，但被删掉的素材必须自动从勾选里剔除，否则点生成会整批报「部分素材不存在」
  await window.evaluate(async () => {
    const list = await window.moliu.materials.list()
    await window.moliu.materials.remove(list.find((material) => material.title === '访谈摘录').id)
  })
  if (await window.getByRole('button', { name: '关闭新建草稿', exact: true }).isVisible()) await window.getByRole('button', { name: '关闭新建草稿', exact: true }).click()
  await window.getByRole('button', { name: '素材库', exact: true }).click()
  await window.getByRole('button', { name: '文章创作', exact: true }).click()
  await window.locator('.articles-page h1').waitFor()
  await window.getByRole('button', { name: '新建草稿' }).click()
  await picker.getByText('引用素材（已选 2）').waitFor()
  console.log('Material smoke test passed: encrypted search service, web/image snapshot and manual text import, long-list search, selection kept across a trip to the library, deleted material dropped from the selection')
} finally {
  await application.close()
  await new Promise((resolve) => server.close(resolve))
}

const database = new DatabaseSync(resolve(userDataDir, 'moliu.db'))
const materialRows = database.prepare('SELECT kind, title, summary FROM materials ORDER BY created_at ASC').all()
const secretRow = database.prepare('SELECT encrypted_key FROM provider_secrets WHERE provider_id = ?').get('doubao-search')
database.close()
if (materialRows.length !== (process.env.MOLIU_SMOKE_LIVE_WEB === '1' ? 16 : 15)
  || !materialRows.some((row) => row.title === '未配置搜索的素材验收')
  || materialRows.some((row) => row.title === '访谈摘录')
  || !['中途补的素材甲', '中途补的素材乙'].every((title) => materialRows.some((row) => row.title === title))
  || JSON.stringify(materialRows).includes('这段全文不得进入素材库。') || !secretRow) {
  throw new Error('Material snapshots or encrypted search key were not persisted as expected')
}

const requiredPrefix = `${smokeRoot}${sep}`
if (!userDataDir.startsWith(requiredPrefix)) throw new Error('Refusing to clean an unexpected smoke-test directory')
await rm(userDataDir, { recursive: true, force: true })

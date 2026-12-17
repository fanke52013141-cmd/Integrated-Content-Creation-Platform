import assert from 'node:assert/strict'
import { mkdir, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright-core'

const isolation = process.env.QARES
if (!isolation?.startsWith('/tmp/gpaper.') || !process.env.MOLIU_USER_DATA_DIR?.startsWith(isolation + '/')) {
  throw new Error('Use the isolated desktop QA profile and localhost-only launcher')
}
const driver = resolve(process.argv[2] || '../xinliu-flow-qa/launch.cjs')
const app = await electron.launch({
  cwd: process.cwd(),
  executablePath: resolve('node_modules/electron/dist/electron'),
  args: ['--no-sandbox', '--disable-gpu', '--password-store=basic', '--disable-background-networking', driver]
})
const output = join(isolation, 'carousel-output')
await mkdir(output)
try {
  await app.evaluate(({ dialog, shell }, directory) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] })
    shell.openPath = async () => ''
  }, output)
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.evaluate(() => localStorage.setItem('moliu:first-creation-guide:v1', 'done'))
  await page.reload()
  const draft = await page.evaluate(async () => {
    const { articles, visuals } = window.moliu
    const draft = await articles.save({ materialIds: [], manualOutline: '', status: 'draft', source: 'manual', rawMarkdown: '# 卡片试验\\n\\n第一段：不改写。\\n\\n第二段：试试卡片。'.replaceAll('\\n', '\n') })
    const pack = await visuals.createManualPack(draft.id)
    const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGN4/eErAAWaAtFiNrgxAAAAAElFTkSuQmCC'
    const image = await visuals.importImageData({packId: pack.id, kind: 'inline', slot: 1, prompt: '', fileName: 'sample.png', data: Uint8Array.from(atob(pixel), c => c.charCodeAt(0)).buffer })
    return articles.save({ id: draft.id, expectedVersionId: draft.currentVersionId, materialIds: [], manualOutline: '', status: 'draft', source: 'manual', rawMarkdown: draft.rawMarkdown + '\n\n![样例](moliu-asset://assets/' + image.fileName + ')' })
  })
  async function open() {
    await page.evaluate(id => { location.hash = '/publishing?platform=wechat-newspic&articleId=' + id }, draft.id)
    await page.getByRole('region', { name: '从文章制作多页图文' }).waitFor()
  }
  await open()
  const builder = page.getByRole('region', { name: '从文章制作多页图文' })
  assert.equal(await builder.getByRole('radio', { name: /原文分页/ }).isChecked(), true)
  assert.equal(await builder.getByRole('combobox', { name: '生成模型' }).count(), 0)
  await builder.getByRole('button', { name: '制作图文', exact: true }).click()
  await page.getByRole('region', { name: '小绿书图片预览' }).locator('iframe').nth(1).waitFor()
  assert.match(await page.getByRole('region', { name: '小绿书图片预览' }).locator('iframe').nth(1).getAttribute('srcdoc'), /第一段：不改写。/)
  await page.getByRole('button', { name: '保存卡片组' }).click()
  await page.waitForFunction(async id => (await window.moliu.publishCards.list()).some(g=>g.source?.articleId===id && g.pages.length===2),draft.id)
  const original = (await page.evaluate(() => window.moliu.publishCards.list()))[0]
  assert.equal(original.source.versionId,draft.currentVersionId)
  const exported = await page.evaluate(({id,updatedAt}) => window.moliu.publishCards.deliver({id,updatedAt,platform:'wechat-newspic',action:'export'}),original)
  assert.deepEqual((await readdir(exported.deliveries[0].reference)).sort(), ['01.png', '02.png', '发布信息.json', '发布文案.txt'].sort())

  await builder.getByRole('radio', { name: /AI 提炼要点/ }).check()
  await builder.getByRole('combobox', { name: '生成模型' }).waitFor()
  await builder.getByRole('radio', { name: /已有配图/ }).check()
  await builder.getByRole('button', { name: '制作图文', exact: true }).click()
  await page.getByRole('region', { name: '小绿书图片预览' }).locator('img').waitFor()
  await page.getByRole('button', { name: '保存卡片组' }).click()
  await page.waitForFunction(() => window.moliu.publishCards.list().then(groups=>groups.some(g=>g.pages.length===1 && g.pages[0].type==='image')))
  const imageGroup = await page.evaluate(() => window.moliu.publishCards.list().then(groups => groups.find(g=>g.pages[0].type==='image')))
  assert.equal(imageGroup.source.versionId,draft.currentVersionId)

  const revised = await page.evaluate(async draft => window.moliu.articles.save({ id: draft.id, expectedVersionId: draft.currentVersionId, materialIds: [], manualOutline: '', status: 'draft', source: 'manual', rawMarkdown: draft.rawMarkdown + '\n\n新版本。' }),draft)
  const staleError = await page.evaluate(({id,updatedAt}) => window.moliu.publishCards.deliver({id,updatedAt,platform:'wechat-newspic',action:'push',appId:'unreal'}).then(() => null,error=>error.message),imageGroup)
  assert.match(staleError, /文章版本已变化/)
  await page.reload()
  await open()
  await page.getByText('来源文章已更新或不可用。', {exact: false}).waitFor()
  await page.getByRole('button', { name: '复制为独立历史组' }).click()
  await page.getByRole('button', { name: '确认复制旧内容' }).click()
  await page.waitForFunction(() => window.moliu.publishCards.list().then(groups=>groups.some(g=>!g.source && g.title.endsWith('（独立历史组）'))))
  const final = await page.evaluate(() => window.moliu.publishCards.list())
  assert.ok(final.some(g=>g.id===imageGroup.id && g.source.versionId!==revised.currentVersionId))
  assert.ok(final.some(g=>g.id===original.id && g.deliveries.some(d=>d.status==='exported')))
  console.log('图文浏览验证通过：无模型原文分页、原文 PNG 导出、采用图片、识别旧版、拒绝旧稿推送、独立历史副本和原组留存。AI 模式只检验界面。')
} finally {
  await app.close()
}

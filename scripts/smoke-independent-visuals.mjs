import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {mkdtemp, readFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {resolve, join} from 'node:path'
import {_electron as electron} from 'playwright-core'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAEAAAAAwCAYAAAChS3wfAAAAe0lEQVR4nO3QQRHAIADAMMAuWnGChyEjjzUKep337G/82NIBWgN0gNYAHaA1QAdoDdABWgN0gNYAHaA1QAdoDdABWgN0gNYAHaA1QAdoDdABWgN0gNYAHaA1QAdoDdABWgN0gNYAHaA1QAdoDdABWgN0gNYAHaA1QAdoD2FdA4OxyBq1AAAAAElFTkSuQmCC'
let requests = 0, unexpected = 0, lastInput
const server = createServer(async (req,res) => {
  res.setHeader('Content-Type','application/json')
  if (req.method !== 'POST' || req.url !== '/v1/images/generations') { unexpected++; res.writeHead(404).end('{}'); return }
  requests++
  let raw = ''; for await (const part of req) raw += part
  lastInput = JSON.parse(raw)
  res.end(JSON.stringify({data:[{b64_json:png}]}))
})
await new Promise(done => server.listen(0,'127.0.0.1',done))
const root = await mkdtemp(join(tmpdir(),'moliu-independent-'))
let app
const linux = process.platform === 'linux'
const launch = async () => {
  const wrapped = process.env.MOLIU_INDEPENDENT_LAUNCHER
  app = await electron.launch({executablePath:resolve(linux?'node_modules/electron/dist/electron':'node_modules/electron/dist/electron.exe'),
    args:[...(linux ? ['--no-sandbox'] : []),wrapped || '.'], env:{...process.env,MOLIU_USER_DATA_DIR:root}})
  if (linux && wrapped) await app.evaluate(({safeStorage}) => {
    // The temporary Linux profile has no desktop keyring; only a fake loopback token is stored.
    if (!safeStorage.isEncryptionAvailable()) safeStorage.setUsePlainTextEncryption(true)
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(10000)
  await page.evaluate(() => localStorage.setItem('moliu:first-creation-guide:v1','done'))
  return page
}
try {
  let page = await launch()
  const port = server.address().port
  const style = await page.evaluate(async port => {
    await window.moliu.providers.save({displayName:'独立生图测试服务',protocol:'openai-compatible',baseUrl:`http://127.0.0.1:${port}/v1`,defaultModel:'only-image',enabled:true,isRelay:false,capabilities:{chat:false,jsonMode:false,streaming:false,vision:false,image:true},models:[{modelId:'only-image',displayName:'测试图片模型',kind:'image',reasoningVariants:[],isDefault:true,enabled:true}],apiKey:'loopback-only'})
    return window.moliu.visuals.studio.saveStyle({name:'旧报纸',description:'保留轻微的印刷网点',colors:'米白',medium:'纸感',composition:'留白',avoid:'文字',references:[],extra:[{id:crypto.randomUUID(),name:'质感',value:'亚光'}]})
  },port)
  await page.reload()
  await page.getByRole('button',{name:'智能配图',exact:true}).click()
  await page.getByLabel('生图提示词',{exact:true}).fill('一只在站台看报的浣熊')
  await page.getByRole('button',{name:'风格模板',exact:true}).click()
  await page.getByRole('option',{name:'旧报纸 · V1',exact:true}).click()
  await page.getByRole('button',{name:'生成一张图片',exact:true}).click()
  await page.getByRole('button',{name:'确认生成',exact:true}).click()
  await page.locator('.independent-preview').waitFor().catch(async error => {
    console.error('Independent fixture diagnostic:',{requests,unexpected,lastInput,jobs:await page.evaluate(() => window.moliu.visuals.studio.listIndependent()),alerts:await page.getByRole('alert').allTextContents()})
    throw error
  })
  assert.ok(await page.locator('.independent-preview').evaluate(async img => { await img.decode(); return img.naturalWidth > 0 }))
  assert.equal(requests,1); assert.equal(unexpected,0)
  assert.match(lastInput.prompt,/质感：亚光/)
  const job = await page.evaluate(async () => (await window.moliu.visuals.studio.listIndependent())[0])
  assert.equal(job.style.versionId,style.versionId)
  await page.evaluate(async input => window.moliu.visuals.studio.startIndependent(input),job.input)
  assert.equal(requests,1,'same request ID cannot send a second POST')
  // Only the system file dialog is stubbed; the IPC and file write are real.
  const exportPath = join(root,'exported-independent.png')
  await app.evaluate(({dialog}) => { dialog.showSaveDialog = async () => ({canceled:true}) })
  await page.getByRole('button',{name:'保存 PNG',exact:true}).click()
  await page.waitForFunction(() => [...document.querySelectorAll('button')].find(el=>el.textContent.trim()==='保存 PNG')?.disabled===false)
  assert.equal(await readFile(exportPath).then(()=>true,()=>false),false)
  await app.evaluate(({dialog},filePath) => { dialog.showSaveDialog = async () => ({canceled:false,filePath}) },exportPath)
  await page.getByRole('button',{name:'保存 PNG',exact:true}).click()
  await page.getByText('PNG 已保存',{exact:true}).waitFor()
  assert.deepEqual((await readFile(exportPath)).subarray(0,8),Buffer.from([137,80,78,71,13,10,26,10]))
  assert.equal(requests,1,'saving locally does not call the model')
  if (process.env.MOLIU_INDEPENDENT_SMOKE_SCREENSHOT) {
    await page.setViewportSize({width:1440,height:900})
    await page.screenshot({path:process.env.MOLIU_INDEPENDENT_SMOKE_SCREENSHOT})
  }
  const article = await page.evaluate(async () => window.moliu.articles.save({rawMarkdown:'# 待配图测试文章\n\n初稿正文。',materialIds:[],manualOutline:'',status:'draft',source:'manual'}))
  await page.getByRole('button',{name:'复用到文章',exact:true}).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button',{name:'文章',exact:true}).click()
  await page.getByRole('option').filter({hasText:'待配图测试文章'}).click()
  await dialog.getByRole('button',{name:'确认添加',exact:true}).click()
  await dialog.waitFor({state:'hidden'})
  const verified = await page.evaluate(async article => {
    const pack = (await window.moliu.visuals.list(article.id)).find(x => x.kind === 'manual')
    const candidate = (await window.moliu.visuals.listAssets(pack.id))[0]
    const version = await window.moliu.articles.get(article.id)
    return {candidate, version}
  },article)
  assert.equal(verified.version.currentVersionId,article.currentVersionId)
  assert.notEqual(verified.candidate.url,job.image.url)
  const original = await readFile(join(root,'images',job.image.fileName))
  assert.ok(original.length > 0)
  assert.deepEqual(await readFile(join(root,'images',verified.candidate.fileName)),original)
  assert.deepEqual(await readFile(exportPath),original)
  await page.evaluate(id => window.moliu.articles.remove(id),article.id)
  assert.deepEqual(await readFile(join(root,'images',job.image.fileName)),original)
  await app.close(); app = undefined
  page = await launch()
  await page.reload()
  await page.getByRole('button',{name:'智能配图',exact:true}).click()
  await page.locator('.independent-preview').waitFor()
  assert.ok(await page.locator('.independent-preview').evaluate(async img => { await img.decode(); return img.naturalWidth > 0 }))
  assert.equal(requests,1,'restarting does not regenerate the historical image')
  assert.equal(unexpected,0)
  console.log('PASS browser: image-only provider, style+extra, one generation, idempotent request, save/cancel, explicit article copy, version unchanged, deletion and restart preserve original.')
} finally {
  await app?.close()
  await new Promise(done => server.close(done))
  await rm(root,{recursive:true,force:true})
}

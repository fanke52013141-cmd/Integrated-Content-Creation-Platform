import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { electron } from './lib/electron-test.mjs'
import { capture } from './lib/evidence.mjs'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMQmG36HwADfwHg2WmMcAAAAABJRU5ErkJggg==','base64')
const calls = { planning:0, prompts:0, image:0, edit:0, upload:0, vision:0 }
const server = createServer(async(req,res)=>{
  let raw='';for await(const chunk of req) raw+=chunk
  res.setHeader('Content-Type','application/json')
  if(req.url?.endsWith('/uploads/images')) {calls.upload++;res.end(JSON.stringify({url:`http://127.0.0.1:${server.address().port}/reference.png`}));return}
  if(req.url?.endsWith('/images/edits')) {calls.edit++;assert.match(raw,/reference\.png/);assert.match(raw,/high/);assert.match(raw,/3072x1728|4032x1728/);res.end(JSON.stringify({data:[{b64_json:png.toString('base64')}]}));return}
  if(req.url?.endsWith('/images/generations')) {calls.image++;res.end(JSON.stringify({data:[{b64_json:png.toString('base64')}]}));return}
  const body=JSON.parse(raw),system=body.messages[0].content
  let content
  if(typeof body.messages[0].content!=='string') {calls.vision++;content='暖色纸感插画，米白背景，深棕线条，柔和光线，留白构图。'}
  else if(system.includes('先规划内容')){
    calls.planning++
    content=JSON.stringify({reasoning:'顶部图建立阅读氛围，正文图解释第一段。',pictures:[
      {kind:'cover',subject:'文章主视觉',purpose:'用于分享入口',blockIndex:0,ratio:'21:9',alt:'文章封面',priority:'required'},
      {kind:'header',subject:'正文开篇场景',purpose:'建立氛围',blockIndex:0,ratio:'16:9',alt:'开篇插画',priority:'required'},
      {kind:'inline',subject:'注意力分散的场景',purpose:'解释第一段',blockIndex:1,ratio:'16:9',alt:'注意力分散',priority:'required'}]})
  }else{
    calls.prompts++
    const data=JSON.parse(body.messages[1].content)
    content=JSON.stringify({pictures:data.pictures.map(p=>({id:p.id,prompt:`${p.subject}。暖色纸感插画，主体清晰，不含文字和水印。`}))})
  }
  res.end(JSON.stringify({model:'studio-smoke',choices:[{message:{content},finish_reason:'stop'}]}))
})
await new Promise(done=>server.listen(0,'127.0.0.1',done))
const root=await mkdtemp(join(tmpdir(),'moliu-visual-studio-'))
let app
try{
  app=await electron.launch({executablePath:resolve('node_modules/electron/dist/electron.exe'),args:['.'],env:{...process.env,MOLIU_USER_DATA_DIR:root}})
  let page=await app.firstWindow()
  page.setDefaultTimeout(12000)
  // 本冒烟不依赖首启引导：预先标记完成，避免 reload 后引导遮罩挡住导航（与 smoke-materials 同因）
  await page.evaluate(() => localStorage.setItem('moliu:first-creation-guide:v1', 'done'))
  await page.waitForLoadState('domcontentloaded')
  const rendererErrors=[];page.on('pageerror',e=>rendererErrors.push(e.message))
  const ids=await page.evaluate(async port=>{
    // 模型按类型分流：文本模型跑规划/提示词，生图模型单独一个标识（各自是本类型的默认）
    const provider=await window.moliu.providers.save({displayName:'配图验收模型',protocol:'openai-compatible',baseUrl:`http://127.0.0.1:${port}/v1`,defaultModel:'studio-smoke',enabled:true,isRelay:false,capabilities:{chat:true,jsonMode:true,streaming:false,vision:true,image:true},models:[{modelId:'studio-smoke',displayName:'配图文本模型',kind:'text',reasoningVariants:[],isDefault:true,enabled:true},{modelId:'studio-smoke-image',displayName:'配图生图模型',kind:'image',reasoningVariants:[],isDefault:true,enabled:true,pricePerImage:0.01}],apiKey:'local-test'})
    const account=await window.moliu.accounts.save({status:'draft',source:'manual',fields:[{id:crypto.randomUUID(),name:'账号名称',value:'配图验收账号',isDefault:true}],wizardAnswers:[]})
    const article=await window.moliu.articles.save({accountId:account.id,materialIds:[],manualOutline:'',status:'draft',source:'manual',rawMarkdown:'# 配图验收文章\n\n第一段说明注意力分散的问题。\n\n## 调整方式\n\n第二段给出具体方法。'})
    return{providerId:provider.id,accountId:account.id,articleId:article.id,markdown:article.rawMarkdown}
  },server.address().port)
  await page.reload();await page.getByRole('button',{name:'智能配图',exact:true}).click()
  await page.getByRole('button',{name:/^文章配图/}).click()
  const outline = page.locator('.studio-plan-outline ol')
  await outline.waitFor()
  assert.ok(await outline.evaluate(el => {
    const style = getComputedStyle(el)
    return parseFloat(style.paddingInlineStart) >= 2 * parseFloat(style.fontSize)
  }), '文章结构滚动列表至少为序号保留两字宽')
  await page.getByRole('button',{name:'创建配图风格',exact:true}).click()
  const dialog=page.getByRole('dialog')
  await mkdir(resolve('artifacts/visual-audit'),{recursive:true})
  await capture(page,{path:resolve('artifacts/visual-audit/style-dialog.png')})
  await dialog.getByLabel('风格名称',{exact:true}).fill('暖色纸感')
  await dialog.getByLabel('风格描述',{exact:true}).fill('温暖、简洁的公众号插画')
  const referenceInput = dialog.getByLabel('主参考图（PNG／JPG／WebP，10MB 以内）')
  await referenceInput.setInputFiles({name:'invalid.txt',mimeType:'text/plain',buffer:Buffer.from('not an image for validation')})
  await dialog.getByRole('alert').waitFor()
  await referenceInput.setInputFiles({name:'reference.png',mimeType:'image/png',buffer:png})
  await dialog.locator('.studio-reference').waitFor()
  await dialog.getByRole('button',{name:'移除参考图',exact:true}).click()
  await dialog.locator('.studio-reference').waitFor({state:'hidden'})
  await dialog.getByRole('button',{name:'按描述生成风格样图',exact:true}).click()
  await dialog.locator('.studio-reference').waitFor()
  await dialog.getByRole('button',{name:'AI 提取风格描述',exact:true}).click()
  await page.waitForFunction(()=>document.querySelector('.studio-dialog textarea') && [...document.querySelectorAll('.studio-dialog textarea')].some(el=>el.value.includes('米白背景')))
  await dialog.getByRole('button',{name:'保存风格版本',exact:true}).click()
  await dialog.waitFor({state:'hidden'})
  await page.getByRole('button',{name:'2 风格与提示词',exact:true}).click()
  assert.ok(await page.locator('.visual-studio-workflow').evaluate(el => {
    const nav = el.querySelector('.studio-config-column').getBoundingClientRect()
    const content = el.querySelector('.studio-flow-content').getBoundingClientRect()
    return nav.bottom <= content.top && content.width >= el.clientWidth - 1
  }), '风格阶段应收起空设置列，步骤导航不能遮挡内容')
  await page.getByRole('button',{name:'当前公众号的默认配图风格',exact:true}).click()
  await capture(page,{path:resolve('artifacts/visual-audit/default-style-menu.png')})
  await page.getByRole('option',{name:'暖色纸感',exact:true}).click()
  await page.getByRole('button',{name:'1 内容方案',exact:true}).click()
  await page.getByRole('button',{name:'AI 生成配图方案',exact:true}).click()
  await page.locator('.studio-picture').nth(2).waitFor()
  await capture(page,{path:resolve('artifacts/visual-audit/plan.png')})
  assert.equal(await page.locator('.studio-picture').count(),3)
  assert.equal(await page.locator('.visual-studio-workflow').getAttribute('data-stage'),'plan','Planning never changes the current stage')
  // Persisted editable plan passes the same strict IPC boundary used by real users.
  const anchor = page.locator('.studio-picture').nth(2).getByRole('button',{name:'插入位置',exact:true})
  await anchor.click()
  await capture(page,{path:resolve('artifacts/visual-audit/anchor-menu.png')})
  await page.getByRole('option',{name:'正文顶部',exact:true}).click()
  assert.match(await anchor.innerText(),/正文顶部/,'Insertion location updates')
  await anchor.click()
  await page.getByRole('option',{name:/第 2 段后 · 第一段说明注意力分散的问题。/}).click()
  const ratio = page.locator('.studio-picture').first().getByRole('button',{name:'比例',exact:true})
  await ratio.click()
  await capture(page,{path:resolve('artifacts/visual-audit/ratio-menu.png')})
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  assert.match(await ratio.innerText(),/1:1/,'Ratio can be selected by keyboard')
  await ratio.click()
  await page.getByRole('option',{name:'21:9',exact:true}).click()
  await page.locator('.studio-picture').nth(2).getByLabel('图注（留空则隐藏）').fill('正文图注验收')
  await page.getByRole('button',{name:'保存方案修改',exact:true}).click()
  await page.getByRole('button',{name:'下一步：风格与提示词',exact:true}).click()
  assert.match(await page.getByLabel('本篇配图风格',{exact:false}).innerText(),/暖色纸感/)
  // 2026-11-03 参考方式改为分段直选控件，直接采集控件状态
  await capture(page,{path:resolve('artifacts/visual-audit/reference-menu.png')})
  await page.setViewportSize({width:900,height:700})
  await page.getByRole('group',{name:'参考方式'}).getByRole('button',{name:'仅文字',exact:true}).click()
  const narrowMenu=await page.getByRole('group',{name:'参考方式'}).evaluate(el=>{const r=el.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:innerWidth,height:innerHeight}})
  assert.ok(narrowMenu.left>=0 && narrowMenu.right<=narrowMenu.width && narrowMenu.top>=0 && narrowMenu.bottom<=narrowMenu.height,'Reference control remains within the narrow viewport')
  // 恢复图片参考，后续批量生成应继续走参考图编辑接口
  await page.getByRole('group',{name:'参考方式'}).getByRole('button',{name:'图片参考',exact:true}).click()
  await capture(page,{path:resolve('artifacts/visual-audit/reference-menu-narrow.png')})
  await page.keyboard.press('Escape')
  await page.setViewportSize({width:1440,height:900})
  await capture(page,{path:resolve('artifacts/visual-audit/style.png')})
  await page.getByRole('button',{name:'生成／更新提示词',exact:true}).click()
  await page.waitForFunction(()=>[...document.querySelectorAll('.studio-picture textarea')].some(el=>el.value.includes('不含文字和水印')))
  assert.equal(await page.locator('.visual-studio-workflow').getAttribute('data-stage'),'style','Prompt generation never hides the prompt')
  await page.getByRole('button',{name:'下一步：生成与选图',exact:true}).click()
  // 2026-11-03 出图质量/分辨率改为分段直选控件
  await page.getByRole('group',{name:'出图质量'}).getByRole('button',{name:'高',exact:true}).click()
  await capture(page,{path:resolve('artifacts/visual-audit/quality-menu.png')})
  await page.getByRole('group',{name:'生图分辨率'}).getByRole('button',{name:'2K',exact:true}).click()
  await capture(page,{path:resolve('artifacts/visual-audit/resolution-menu.png')})
  // 从用户入口验收：各图位张数独立、确认数和实际请求逐张一致；已生成的位置不重复收费。
  const counts = page.getByLabel('候选张数', { exact: true })
  await counts.nth(0).selectOption('4')
  assert.deepEqual(await counts.evaluateAll(items => items.map(item => item.value)), ['4', '1', '1'])
  await page.locator('.studio-picture').first().getByRole('button',{name:'生成本图／样图',exact:true}).click()
  assert.match(await dialog.innerText(), /生成 4 张图片？[\s\S]*\$0\.040/)
  await dialog.getByRole('button',{name:'开始生成',exact:true}).click()
  await page.locator('.studio-jobs summary').filter({ hasText: '4/4 已完成' }).waitFor()
  assert.equal(calls.edit, 4)
  await page.locator('.studio-picture').first().getByRole('button',{name:'采用此图',exact:true}).first().click()
  await counts.nth(1).selectOption('2')
  await counts.nth(2).selectOption('3')
  await page.getByRole('button',{name:'生成剩余图片／更新旧图',exact:true}).click()
  assert.match(await dialog.innerText(), /生成 5 张图片？[\s\S]*\$0\.050/)
  await dialog.getByRole('button',{name:'开始生成',exact:true}).click()
  await page.locator('.studio-jobs summary').filter({ hasText: '5/5 已完成' }).waitFor()
  assert.deepEqual(await page.locator('.studio-picture').evaluateAll(cards => cards.map(card => card.querySelectorAll('.studio-candidates figure').length)), [4, 2, 3])
  await page.locator('.studio-picture').first().scrollIntoViewIfNeeded()
  await capture(page,{path:resolve('artifacts/visual-audit/candidates.png')})
  for(const index of [1,2]){
    await page.locator('.studio-picture').nth(index).getByRole('button',{name:'采用此图',exact:true}).first().click()
    await page.locator('.studio-picture').nth(index).getByRole('button',{name:'已采用',exact:true}).waitFor()
  }
  await page.getByRole('button',{name:'预览并应用文章',exact:true}).click()
  const preview=page.getByRole('dialog')
  await preview.getByRole('heading',{name:'配图应用预览'}).waitFor()
  await mkdir(resolve('artifacts/ui-layout-optimized'), {recursive:true})
  await preview.screenshot({path:resolve('artifacts/ui-layout-optimized/visual-application-preview.png'),animations:'disabled'})
  assert.equal(await preview.locator('.modal-scroll-body').count(),1,'Preview uses a separate scroll area')
  const previewBounds=await preview.evaluate(el=>{const body=el.querySelector('.modal-scroll-body').getBoundingClientRect();const footer=el.querySelector('footer').getBoundingClientRect();return {bodyBottom:body.bottom,footerTop:footer.top,footerBottom:footer.bottom,viewport:innerHeight}})
  assert.ok(previewBounds.bodyBottom<=previewBounds.footerTop+1 && previewBounds.footerBottom<=previewBounds.viewport,'Preview actions stay visible')
  await capture(page,{path:resolve('artifacts/visual-audit/preview.png')})
  assert.equal(await preview.locator('.studio-article-preview img').count(),2)
  if (process.env.MOLIU_SKIP_PUBLISH_CHECK !== '1') {
    await page.evaluate(articleId => window.moliu.publishing.saveForm({
      articleId, layoutId: '', appId: '', coverAssetId: '', thumbMediaId: '', author: '手写作者',
      publishTitle: '发布标题与文章标题不同', digest: '保留手写摘要', contentSourceUrl: ''
    }), ids.articleId)
  }
  await preview.getByRole('button',{name:'确认应用并保存版本',exact:true}).click()
  await preview.waitFor({state:'hidden'})
  const result=await page.evaluate(async ({id, skipPublish})=>({article:await window.moliu.articles.get(id),form:skipPublish ? null : await window.moliu.publishing.getForm(id)}),{id:ids.articleId,skipPublish:process.env.MOLIU_SKIP_PUBLISH_CHECK==='1'})
  assert.equal((result.article.rawMarkdown.match(/moliu-asset/g)??[]).length,2)
  if (process.env.MOLIU_SKIP_PUBLISH_CHECK !== '1') {
    assert.ok(result.form?.coverAssetId)
    assert.equal(result.form.publishTitle, '发布标题与文章标题不同')
    assert.equal(result.form.author, '手写作者')
    assert.equal(result.form.digest, '保留手写摘要')
  }
  assert.equal(calls.edit,9);assert.equal(calls.upload,9);assert.equal(calls.vision,1)
  await page.getByRole('button',{name:'撤销本次应用',exact:true}).click()
  await page.getByText('已撤销本次配图，文章保留历史版本',{exact:true}).waitFor()
  const undone=await page.evaluate(id=>window.moliu.articles.get(id),ids.articleId)
  assert.equal(undone.rawMarkdown,ids.markdown)
  // Unsaved edits survive switching away from the workbench.
  await page.getByRole('button',{name:'1 内容方案',exact:true}).click()
  await page.locator('.studio-picture').first().getByLabel('图注（留空则隐藏）').fill('未保存的图注')
  assert.equal(await page.getByRole('button',{name:'历史配图',exact:true}).count(),0)
  await page.getByRole('button',{name:'创作台',exact:true}).click()
  await page.getByRole('button',{name:'智能配图',exact:true}).click()
  await page.getByRole('button',{name:/^文章配图/}).click()
  await page.getByText('已恢复本地未保存的方案修改，请保存后继续',{exact:true}).waitFor()
  assert.equal(await page.locator('.studio-picture').first().getByLabel('图注（留空则隐藏）').inputValue(),'未保存的图注')
  await page.getByRole('button',{name:'保存方案修改',exact:true}).click()
  await page.evaluate(()=>{for(const el of document.querySelectorAll('*')) if(el.scrollTop) el.scrollTop=0})
  await page.locator('.studio-picture').first().getByLabel('图注（留空则隐藏）').fill('跨重启自动草稿')
  await page.getByText('编辑已自动暂存到本机，可在重启后恢复',{exact:true}).waitFor()
  await app.evaluate(({BrowserWindow})=>{for(const win of BrowserWindow.getAllWindows())win.destroy()}).catch(()=>undefined)
  await app.close().catch(()=>undefined)
  app=await electron.launch({executablePath:resolve('node_modules/electron/dist/electron.exe'),args:['.'],env:{...process.env,MOLIU_USER_DATA_DIR:root}})
  page=await app.firstWindow();page.setDefaultTimeout(12000);await page.waitForLoadState('domcontentloaded')
  await page.getByRole('button',{name:'智能配图',exact:true}).click()
  await page.getByRole('button',{name:/^文章配图/}).click()
  await page.getByText('已恢复本地未保存的方案修改，请保存后继续',{exact:true}).waitFor()
  assert.equal(await page.locator('.studio-picture').first().getByLabel('图注（留空则隐藏）').inputValue(),'跨重启自动草稿')
  await page.getByRole('button',{name:'保存方案修改',exact:true}).click()
  await page.getByRole('button',{name:'3 生成与选图',exact:true}).click()
  await mkdir(resolve('artifacts'),{recursive:true})
  await page.screenshot({path:resolve('artifacts/visual-studio.png'),fullPage:true})
  await page.setViewportSize({width:900,height:900})
  await page.screenshot({path:resolve('artifacts/visual-studio-narrow.png'),fullPage:true})
  await page.evaluate(async id => {
    const article = await window.moliu.articles.get(id)
    await window.moliu.articles.save({ ...article, source:'manual', rawMarkdown:article.rawMarkdown.replace('第一段说明注意力分散的问题。','第一段详细说明注意力分散的问题。') })
  }, ids.articleId)
  await page.reload({waitUntil:'domcontentloaded'})
  await page.getByRole('button',{name:'智能配图',exact:true}).click()
  await page.getByRole('button',{name:/^文章配图/}).click()
  await page.getByRole('button',{name:'预览并应用文章',exact:true}).click()
  const conflictPreview = page.getByRole('dialog',{name:'配图应用预览'})
  await conflictPreview.getByText(/位置需要重新确认/).waitFor()
  await conflictPreview.screenshot({path:resolve('artifacts/ui-layout-optimized/visual-application-conflict.png'),animations:'disabled'})
  await page.setViewportSize({width:960,height:640})
  const conflictBounds = await conflictPreview.evaluate(el => {
    const dialog = el.getBoundingClientRect(), footer = el.querySelector('footer').getBoundingClientRect()
    return {top:dialog.top,bottom:dialog.bottom,footerBottom:footer.bottom,viewport:innerHeight}
  })
  assert.ok(conflictBounds.top >= 0 && conflictBounds.bottom <= conflictBounds.viewport && conflictBounds.footerBottom <= conflictBounds.viewport, 'Conflict preview actions remain visible in a short window')
  await conflictPreview.screenshot({path:resolve('artifacts/ui-layout-optimized/visual-application-conflict-960.png'),animations:'disabled'})
  await page.setViewportSize({width:1440,height:900})
  assert.equal(await conflictPreview.getByRole('button',{name:'确认应用并保存版本'}).isDisabled(),true,'Conflicts block applying a plan')
  await conflictPreview.getByRole('button',{name:'确认此位置并重新预览'}).first().click()
  await conflictPreview.getByText(/位置需要重新确认/).waitFor({state:'hidden'})
  assert.equal(await conflictPreview.getByRole('button',{name:'确认应用并保存版本'}).isDisabled(),true,'Stale article cover and header still require a fresh plan')
  await conflictPreview.getByText(/文章主视觉.*基于旧正文/).waitFor()
  assert.deepEqual(rendererErrors,[])
  console.log(`Visual studio smoke passed: style sample + vision + default binding, AI plan, prompt editing, reference upload and image edits, batch, adoption, preview/application${process.env.MOLIU_SKIP_PUBLISH_CHECK === '1' ? '' : ', cover binding'}, undo and draft recovery.`)
}catch(error){
  if(app){const page=await app.firstWindow();console.error((await page.locator('body').innerText()).slice(-10000));await mkdir(resolve('artifacts'),{recursive:true});await page.screenshot({path:resolve('artifacts/visual-studio-failure.png'),fullPage:true})}
  throw error
}finally{
  if(app)await app.close()
  await new Promise(done=>server.close(done))
  assert.ok(root.startsWith(join(tmpdir(),'moliu-visual-studio-')))
  await rm(root,{recursive:true,force:true})
}

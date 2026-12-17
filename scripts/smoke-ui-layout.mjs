import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { resolve } from 'node:path'

// Independent browser profile; never attaches to a user's open browser.
const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'src/renderer', '--host', '127.0.0.1', '--port', '5176', '--strictPort'], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
let browser
try {
  await new Promise((done, fail) => {
    const timer = setTimeout(() => fail(new Error('UI test server did not start')), 15000)
    server.once('exit', code => { clearTimeout(timer); fail(new Error(`UI test server exited: ${code}`)) })
    server.stdout.on('data', chunk => { if (String(chunk).includes('5176')) { clearTimeout(timer); done() } })
  })
  browser = await chromium.launch({ ...(process.env.MOLIU_BROWSER_EXECUTABLE ? { executablePath: process.env.MOLIU_BROWSER_EXECUTABLE } : { channel: 'msedge' }), headless: true })
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const evidence = resolve('artifacts/ui-layout-optimized')
  await mkdir(evidence, { recursive: true })
  for (const [width, height] of [[1440,900],[1180,720],[960,640]]) {
    await page.setViewportSize({ width, height })
    await page.goto('http://127.0.0.1:5176/?ui-fixtures=1#/articles')
    await page.locator('.article-markdown-editor').waitFor()
    assert.equal(await page.locator('.article-history > [aria-current="true"]').count(), 1, 'Exactly one article version is marked current')
    await page.waitForTimeout(500)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'No horizontal page overflow')
    if (width === 1440) assert.equal(await page.locator('.creation-history').count(), 1, 'Generation history appears once in the article library')
    if (width === 960) {
      assert.equal(await page.locator('.article-workbench > aside').count(), 0, 'Compact workspace does not put article library before editor')
      const toggle = page.getByRole('button', {name: /切换文章/})
      await toggle.click()
      const library = page.getByRole('dialog', {name: /文章库/})
      await library.waitFor()
      await library.getByRole('button', {name: /草稿/}).first().waitFor()
      const history = library.locator('.creation-history')
      await history.locator('summary').click()
      assert.ok(await history.locator('.creation-request').count() > 0, 'Generation history is accessible in the compact article library')
      await history.getByRole('button', {name:'检查内容并另存'}).click()
      const recovery = page.getByRole('dialog', {name:'检查未完成内容'})
      await recovery.waitFor()
      await recovery.getByRole('button', {name:'取消',exact:true}).click()
      await recovery.waitFor({state:'hidden'})
      await history.locator('summary').click()
      await page.screenshot({animations: 'disabled', path:resolve(evidence,'article-library-960.png')})
      await page.keyboard.press('Escape')
      assert.equal(await page.getByRole('dialog').count(), 0)
      assert.equal(await toggle.evaluate(el => el === document.activeElement), true, 'Drawer restores focus to switch button')
    }
    await page.screenshot({animations: 'disabled', path:resolve(evidence,`articles-${width}.png`)})
  }
  await page.setViewportSize({width: 960, height: 640})
  await page.goto('http://127.0.0.1:5176/?ui-fixtures=1#/topics')
  await page.getByRole('button', {name:'手动新建',exact:true}).click()
  const manualTopic = page.getByRole('dialog', {name:'手动新建选题'})
  await manualTopic.getByPlaceholder('例如：为什么创作者应该先写框架，再写正文').fill('窗口布局检查')
  assert.equal(await manualTopic.locator('.manual-topic-fields textarea[placeholder]').count(), 1, 'Only the title needs an example')
  assert.equal(await manualTopic.getByRole('button', {name:'创建选题'}).isVisible(), true, 'Manual topic actions remain visible in a short window')
  await manualTopic.getByRole('button', {name:'取消',exact:true}).click()
  await page.goto('http://127.0.0.1:5176/?ui-fixtures=1#/articles')
  await page.locator('.article-markdown-editor').waitFor()
  const extraTools = page.locator('.article-extra-tools')
  const extraToolsTrigger = extraTools.locator('summary')
  await extraToolsTrigger.focus()
  await page.keyboard.press('Enter')
  await extraTools.getByRole('button', {name:'导入并插入图片'}).waitFor()
  await extraTools.getByRole('button', {name:'HTML',exact:true}).waitFor()
  await page.keyboard.press('Escape')
  assert.equal(await extraTools.evaluate(el => el.open), false, 'Escape closes image and export actions')
  assert.equal(await extraToolsTrigger.evaluate(el => el === document.activeElement), true, 'Closing image and export actions restores focus')
  const visualEdit = page.getByRole('button', {name:'可视化编辑'})
  assert.equal(await visualEdit.isEnabled(), true, 'Simple article can use visual editing')
  await visualEdit.click()
  const visualBody = page.getByRole('textbox', {name:'可视化正文'})
  await visualBody.click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' #ordinary-text')
  await page.getByRole('button', {name:'源码编辑'}).click()
  assert.match(await page.locator('.article-markdown-editor').inputValue(), /\\#ordinary\\-text/, 'Typed Markdown punctuation remains plain text')
  await page.locator('.article-markdown-editor').fill('# 标题\n\n名称 | 数量\n--- | ---\n苹果 | 2')
  assert.equal(await visualEdit.isDisabled(), true, 'Tables cannot be converted by the basic editor')
  await page.goto('http://127.0.0.1:5176/?ui-fixtures=1#/articles')
  await page.locator('.fact-check-panel > summary').click()
  await page.getByText('没有识别到数字线索；仍请人工检查人物、观点和引用。').waitFor()
  await page.goto('http://127.0.0.1:5176/?ui-fixtures=1#/home')
  await page.getByRole('heading', {name:'作品管理'}).waitFor()
  await page.getByRole('searchbox', {name:'搜索作品'}).fill('一次清楚')
  await page.locator('.home-board-list').getByText('演示稿：一次清楚的创作流程').waitFor()
  await page.waitForFunction(() => document.querySelectorAll('.home-board-list article').length === 1)
  assert.equal(await page.locator('.home-board-list article').count(), 1, 'Board searches persisted summaries')
  for (const [route, name] of [['frameworks','编辑模板'],['materials','导入文字 / 研究报告'],['articles','导入现成稿']]) {
    await page.goto(`http://127.0.0.1:5176/?ui-fixtures=1#/${route}`)
    if (route === 'articles') {
      // 2026-11-06 审查：两个导入入口合并为「导入 ▾」菜单（summary 不暴露 button role，用 locator）
      await page.locator('details.article-more-actions > summary', { hasText: '导入' }).first().click()
    }
    if (route === 'materials') await page.getByRole('button', {name: /我的素材/}).click()
    await page.getByRole('button', {name, exact: false}).first().click()
    const dialog = page.getByRole('dialog')
    await dialog.waitFor()
    if (route === 'frameworks') {
      for (let index = 0; index < 8; index += 1) await dialog.getByRole('button', {name:'添加章节',exact:true}).click()
    }
    assert.equal(await dialog.locator('.modal-scroll-body').count(), 1, `${route}: independent scroll body`)
    await dialog.locator('.modal-scroll-body').evaluate(el => {el.scrollTop = el.scrollHeight})
    const geometry = await dialog.evaluate(el => {
      const body = el.querySelector('.modal-scroll-body').getBoundingClientRect()
      const foot = el.querySelector(':scope > footer').getBoundingClientRect()
      const box = el.getBoundingClientRect()
      return {bodyBottom:body.bottom, footerTop:foot.top, footerBottom:foot.bottom, dialogBottom:box.bottom, viewport:innerHeight}
    })
    assert.ok(geometry.bodyBottom <= geometry.footerTop + 1, `${route}: body must end above actions`)
    assert.ok(geometry.footerBottom <= geometry.dialogBottom && geometry.dialogBottom <= geometry.viewport, `${route}: actions remain inside viewport`)
    await page.screenshot({animations: 'disabled', path:resolve(evidence,`${route}-dialog-bottom.png`)})
    await page.keyboard.press('Escape')
  }
  await page.goto('http://127.0.0.1:5176/?ui-fixtures=1#/articles')
  // 2026-11-03 版本历史面板常开，无需展开
  await page.locator('.article-history').getByRole('button', {name:'对比',exact:true}).first().click()
  const comparison = page.getByRole('dialog')
  assert.equal(await comparison.locator('.modal-scroll-body').count(), 1, 'Fragment-based version comparison uses scroll body')
  await page.screenshot({animations:'disabled',path:resolve(evidence,'version-comparison-960.png')})
  await page.keyboard.press('Escape')
  await page.evaluate(() => {
    const startedAt = new Date().toISOString()
    window.moliu.generation.list = async () => [
      { id:'audit-success', domain:'topics', label:'完成的任务', status:'succeeded', startedAt, detail:'完成详情' },
      { id:'audit-failed', domain:'topics', label:'失败的任务', status:'failed', startedAt, detail:'模型连接失败' },
      { id:'audit-partial', domain:'topics', label:'部分完成的任务', status:'partial', startedAt, detail:'部分结果已保存' },
      { id:'audit-running', domain:'topics', label:'运行中的任务', status:'running', startedAt, detail:'正在处理' }
    ]
    window.moliu.generation.cancel = async domain => { window.__auditCancelledDomain = domain; return {cancelled:true} }
  })
  await page.getByRole('button', {name:'生成任务',exact:true}).click()
  const taskDialog = page.getByRole('dialog', {name:'生成任务'})
  assert.equal(await taskDialog.locator('.modal-scroll-body').count(), 1)
  await taskDialog.getByText('模型连接失败').waitFor()
  assert.equal(await taskDialog.getByRole('button', {name:'查看结果与失败原因'}).count(), 2, 'Failed and partial tasks expose their results and reasons')
  assert.equal(await taskDialog.getByRole('button', {name:'取消任务'}).count(), 1, 'Running task exposes cancellation')
  const taskActions = await taskDialog.locator('.task-item').filter({hasText:'运行中的任务'}).locator('.task-item-actions').evaluate(el => {
    const bounds = el.getBoundingClientRect(), buttons = [...el.querySelectorAll('button')].map(button => button.getBoundingClientRect())
    return {left:bounds.left,right:bounds.right,buttons:buttons.map(rect => ({top:rect.top,right:rect.right}))}
  })
  assert.equal(taskActions.buttons.length, 2)
  assert.ok(Math.abs(taskActions.buttons[0].top - taskActions.buttons[1].top) < 1 && taskActions.buttons.every(button => button.right <= taskActions.right + 1), 'Running task actions share a row and fit their group')
  await page.screenshot({animations:'disabled',path:resolve(evidence,'task-center-states-960.png')})
  await page.setViewportSize({width: 640, height: 640})
  const compactTaskBounds = await taskDialog.locator('.task-item').filter({hasText:'运行中的任务'}).evaluate(el => {
    const row = el.getBoundingClientRect()
    return [...el.querySelectorAll('button')].every(button => {
      const rect = button.getBoundingClientRect()
      return rect.left >= row.left && rect.right <= row.right
    })
  })
  assert.ok(compactTaskBounds, 'Running task buttons fit inside their row on a narrow window')
  assert.ok(await taskDialog.locator('.task-item .badge').first().evaluate(el => el.getBoundingClientRect().width < 120), 'Task status badge does not stretch across the row')
  await page.screenshot({animations:'disabled',path:resolve(evidence,'task-center-states-640.png')})
  await page.setViewportSize({width: 960, height: 640})
  await taskDialog.getByRole('button', {name:'取消任务'}).click()
  assert.equal(await page.evaluate(() => window.__auditCancelledDomain), 'topics', 'Task cancellation targets its domain')
  await taskDialog.locator('.task-item').filter({hasText:'失败的任务'}).getByRole('button', {name:'查看结果与失败原因'}).click()
  await taskDialog.locator('.task-candidate').getByText(/模型连接失败/).waitFor()
  await taskDialog.locator('.task-candidate').getByRole('button', { name:'前往模块' }).click()
  await page.waitForFunction(() => location.hash.startsWith('#/topics'))
  await taskDialog.waitFor({state:'hidden'})
  await page.goto('http://127.0.0.1:5176/?ui-fixtures=1#/reviews')
  await page.getByRole('button', {name:'评审角色',exact:true}).click()
  const roleDialog = page.getByRole('dialog')
  await roleDialog.getByRole('button', {name:'评审角色模型',exact:true}).waitFor()
  assert.equal(await roleDialog.locator('.modal-scroll-body').count(), 1)
  await roleDialog.locator('.modal-scroll-body').evaluate(el=>{el.scrollTop=el.scrollHeight})
  await page.screenshot({animations:'disabled',path:resolve(evidence,'review-role-model-960.png')})
  await page.keyboard.press('Escape')
  await page.goto('http://127.0.0.1:5176/?ui-fixtures=1#/frameworks')
  const frameworkAdvanced = page.locator('.framework-advanced')
  await frameworkAdvanced.locator(':scope > summary').click()
  await frameworkAdvanced.getByRole('button', {name:'连接与模型'}).waitFor()
  await frameworkAdvanced.getByRole('group', {name:'生成数量'}).waitFor()
  await frameworkAdvanced.locator(':scope > summary').click()
  const frameworkMenu = page.locator('.framework-page-actions')
  await frameworkMenu.locator('summary').focus()
  await page.keyboard.press('Enter')
  await frameworkMenu.getByRole('button', {name:'导出',exact:true}).click()
  await page.getByRole('menuitem', {name:'导出 JSON'}).focus()
  await page.keyboard.press('Escape')
  assert.equal(await page.getByRole('menuitem', {name:'导出 JSON'}).count(), 0, 'Escape closes the framework export submenu')
  await frameworkMenu.getByRole('button', {name:'导入',exact:true}).click()
  const frameworkImport = page.getByRole('dialog', {name:'导入框架'})
  await frameworkImport.waitFor()
  const frameworkExample = JSON.parse(await frameworkImport.locator('.import-format-help code').innerText())
  assert.equal(frameworkExample.sections.length, 2, 'Compact framework example remains valid JSON')
  await page.waitForFunction(() => document.activeElement?.matches('textarea[name="importContent"]'))
  await page.keyboard.press('Escape')
  await frameworkImport.waitFor({state:'hidden'})
  await page.getByRole('button', {name:'手动新建',exact:true}).click()
  const manualFramework = page.getByRole('dialog', {name:'手动新建框架'})
  for (let i = 0; i < 8; i++) await manualFramework.getByRole('button', {name:'添加章节'}).click()
  const frameworkGeometry = await manualFramework.evaluate(el => {
    const body = el.querySelector('.modal-scroll-body').getBoundingClientRect()
    const footer = el.querySelector('footer').getBoundingClientRect()
    return {bodyBottom:body.bottom,footerTop:footer.top,footerBottom:footer.bottom,viewport:innerHeight}
  })
  assert.ok(frameworkGeometry.bodyBottom <= frameworkGeometry.footerTop + 1 && frameworkGeometry.footerBottom <= frameworkGeometry.viewport, 'Manual framework actions stay visible with many sections in a short window')
  await page.screenshot({animations:'disabled',path:resolve(evidence,'framework-manual-long-960.png')})
  await page.keyboard.press('Escape')
  await manualFramework.waitFor({state:'hidden'})
  await page.goto('http://127.0.0.1:5176/?ui-fixtures=1#/topics')
  await page.locator('.topic-page-actions > summary').click()
  await page.locator('.topic-page-actions').getByRole('button', {name:/^导出当前 \d+ 条$/}).click()
  await page.getByRole('menuitem', {name:'导出 JSON'}).focus()
  await page.keyboard.press('Escape')
  assert.equal(await page.getByRole('menuitem', {name:'导出 JSON'}).count(), 0, 'Escape closes the export submenu')
  assert.equal(await page.locator('.topic-page-actions').evaluate(el => el.open), true, 'Closing the submenu keeps topic actions open')
  await page.getByRole('button', {name:'配置选题字段'}).click()
  const schemaDialog = page.getByRole('dialog', {name:'配置选题字段'})
  for (let i = 0; i < 12; i++) await schemaDialog.getByRole('button', {name:'添加字段'}).click()
  assert.equal(await schemaDialog.locator('.modal-scroll-body').count(), 1, 'Long field list has its own scroll region')
  const schemaGeometry = await schemaDialog.evaluate(el => {
    const body = el.querySelector('.modal-scroll-body').getBoundingClientRect()
    const footer = el.querySelector('footer').getBoundingClientRect()
    return {bodyBottom:body.bottom,footerTop:footer.top,footerBottom:footer.bottom,viewport:innerHeight}
  })
  assert.ok(schemaGeometry.bodyBottom <= schemaGeometry.footerTop + 1 && schemaGeometry.footerBottom <= schemaGeometry.viewport, 'Field actions stay visible when the list grows')
  await page.screenshot({animations:'disabled',path:resolve(evidence,'topic-schema-long-960.png')})
  await page.keyboard.press('Escape')
  await page.goto('http://127.0.0.1:5176/?ui-fixtures=1#/visuals?mode=article')
  await page.getByRole('button', {name:'创建配图风格'}).click()
  const styleDialog = page.getByRole('dialog', {name:'创建配图风格'})
  const styleGeometry = await styleDialog.evaluate(el => {
    const box = el.getBoundingClientRect()
    const input = el.querySelector('textarea').getBoundingClientRect()
    const footer = el.querySelector('footer').getBoundingClientRect()
    return {left:box.left,right:box.right,inputLeft:input.left,inputRight:input.right,footerBottom:footer.bottom,viewport:innerHeight}
  })
  assert.ok(styleGeometry.inputLeft >= styleGeometry.left && styleGeometry.inputRight <= styleGeometry.right && styleGeometry.footerBottom <= styleGeometry.viewport, 'Style fields and actions fit inside the dialog')
  await page.screenshot({animations:'disabled',path:resolve(evidence,'visual-style-dialog-960.png')})
  const referenceFile = styleDialog.getByLabel('主参考图（PNG／JPG／WebP，10MB 以内）')
  await referenceFile.scrollIntoViewIfNeeded()
  const referenceGeometry = await referenceFile.evaluate(el => {
    const field = el.getBoundingClientRect(), body = el.closest('.modal-scroll-body').getBoundingClientRect()
    return {top:field.top,bottom:field.bottom,bodyTop:body.top,bodyBottom:body.bottom}
  })
  assert.ok(referenceGeometry.top >= referenceGeometry.bodyTop && referenceGeometry.bottom <= referenceGeometry.bodyBottom, 'Reference image input can be reached by scrolling the style dialog')
  await page.keyboard.press('Escape')
  await page.goto('http://127.0.0.1:5176/?ui-fixtures=1#/topics')
  if (!(await page.locator('.topic-page-actions').evaluate(el => el.open))) await page.locator('.topic-page-actions > summary').click()
  await page.getByRole('button', {name:'导入',exact:true}).click()
  const importDialog = page.getByRole('dialog', {name:'导入选题'})
  await importDialog.locator('textarea[name="importContent"]').waitFor()
  await importDialog.getByText('JSON 示例').waitFor()
  assert.equal(await importDialog.getByRole('button', {name:'解析预览'}).isDisabled(), true, 'Empty JSON cannot be previewed')
  await page.screenshot({animations:'disabled',path:resolve(evidence,'import-topic-960.png')})
  await page.keyboard.press('Escape')
  await page.goto('http://127.0.0.1:5176/?ui-fixtures=1#/materials')
  await page.getByRole('button', {name:'导入文字 / 研究报告'}).click()
  const materialDialog = page.getByRole('dialog', {name:'添加文字素材'})
  await materialDialog.getByLabel('标题').fill('短窗口素材')
  await materialDialog.getByLabel('摘要 / 摘录').fill('用于检查表单输入')
  const materialGeometry = await materialDialog.evaluate(el => {
    const body = el.querySelector('.modal-scroll-body').getBoundingClientRect()
    const footer = el.querySelector('footer').getBoundingClientRect()
    return {bodyBottom:body.bottom, footerTop:footer.top, footerBottom:footer.bottom, viewport:innerHeight}
  })
  assert.ok(materialGeometry.bodyBottom <= materialGeometry.footerTop + 1 && materialGeometry.footerBottom <= materialGeometry.viewport, 'Material input and actions fit in a short window')
  await materialDialog.getByRole('button', {name:'取消',exact:true}).click()
  await page.goto('http://127.0.0.1:5176/?ui-fixtures=1#/reviews')
  await page.getByRole('button', {name:'手动加问题'}).first().click()
  const problemDialog = page.getByRole('dialog', {name:'手动添加评审问题'})
  await problemDialog.getByRole('button', {name:'严重度'}).click()
  await page.getByRole('option', {name:'高',exact:true}).click()
  assert.equal(await problemDialog.getByRole('button', {name:'严重度'}).innerText(), '高', 'Manual review severity can be changed')
  await problemDialog.getByRole('button', {name:'严重度'}).click()
  await page.screenshot({animations:'disabled',path:resolve(evidence,'review-severity-menu-960.png')})
  await page.keyboard.press('Escape')
  assert.equal(await problemDialog.count(), 1, 'Escape closes the menu before its dialog')
  await page.keyboard.press('Escape')
  await page.goto('http://127.0.0.1:5176/?ui-fixtures=1#/hotspots')
  const hotspotMenu = page.locator('.hotspot-page-actions')
  await hotspotMenu.locator('summary').focus()
  await page.keyboard.press('Enter')
  await hotspotMenu.getByRole('button',{name:'平台授权',exact:true}).click()
  const authDialog = page.getByRole('dialog', {name:'平台授权'})
  await authDialog.waitFor()
  await authDialog.getByRole('button',{name:'关闭',exact:true}).click()
  if (!(await hotspotMenu.evaluate(el => el.open))) await hotspotMenu.locator('summary').click()
  await hotspotMenu.getByRole('button',{name:'导入',exact:true}).click()
  const hotImport = page.getByRole('dialog', {name:'导入热点'})
  await hotImport.locator('textarea[name="importContent"]').waitFor()
  await hotImport.getByRole('button',{name:'取消',exact:true}).click()
  if (!(await hotspotMenu.evaluate(el => el.open))) await hotspotMenu.locator('summary').click()
  await page.getByRole('button',{name:'平台设置',exact:true}).click()
  const sourceDialog=page.getByRole('dialog',{name:'管理热榜平台'})
  await sourceDialog.locator('.source-manager-list article').first().waitFor()
  await sourceDialog.locator('.source-manager-list').evaluate(el=>{el.scrollTop=el.scrollHeight})
  const sourceBounds=await sourceDialog.evaluate(el=>{const box=el.getBoundingClientRect();const head=el.querySelector('header').getBoundingClientRect();const list=el.querySelector('.source-manager-list').getBoundingClientRect();const foot=el.querySelector('footer').getBoundingClientRect();return {top:box.top,bottom:box.bottom,headBottom:head.bottom,listTop:list.top,listBottom:list.bottom,footerTop:foot.top,footerBottom:foot.bottom,height:innerHeight}})
  assert.ok(sourceBounds.top>=0 && sourceBounds.bottom<=sourceBounds.height && sourceBounds.headBottom<=sourceBounds.listTop+1 && sourceBounds.listBottom<=sourceBounds.footerTop+1, `Platform manager controls fit: ${JSON.stringify(sourceBounds)}`)
  await page.screenshot({animations:'disabled',path:resolve(evidence,'hotspot-platform-bottom-960.png')})
  await sourceDialog.getByRole('button',{name:'取消',exact:true}).click()
  await page.getByRole('button',{name:'智能筛选',exact:true}).first().click()
  const hotspotFilter=page.getByRole('dialog',{name:'配置热点筛选'})
  assert.equal(await hotspotFilter.locator('.modal-scroll-body').count(),1,'Hotspot filter has independent scrolling content')
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '已锁定账号')
  assert.equal(await hotspotFilter.locator('.modal-scroll-body').evaluate(el=>el.scrollTop),0,'Opening the filter keeps the first fields in view')
  // Locator.click auto-scrolls its target, which would contaminate this scroll
  // assertion. Click the already visible trigger at its actual coordinates.
  const filterModelBounds = await hotspotFilter.getByRole('button',{name:'筛选模型',exact:true}).boundingBox()
  assert.ok(filterModelBounds, 'The model trigger is visible')
  await page.mouse.click(filterModelBounds.x + filterModelBounds.width / 2, filterModelBounds.y + filterModelBounds.height / 2)
  await page.getByRole('listbox',{name:'筛选模型'}).waitFor()
  await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'listbox' && document.activeElement?.getAttribute('aria-label') === '筛选模型')
  assert.equal(await hotspotFilter.locator('.modal-scroll-body').evaluate(el=>el.scrollTop),0,'Opening a menu does not scroll the surrounding dialog')
  const filterBounds=await hotspotFilter.evaluate(el=>{const h=el.querySelector('header').getBoundingClientRect();const b=el.querySelector('.modal-scroll-body').getBoundingClientRect();const f=el.querySelector('footer').getBoundingClientRect();return {headerTop:h.top,headerBottom:h.bottom,bodyTop:b.top,bodyBottom:b.bottom,footerTop:f.top,footerBottom:f.bottom,height:innerHeight}})
  assert.ok(filterBounds.headerTop>=0 && filterBounds.headerBottom<=filterBounds.bodyTop+1 && filterBounds.bodyBottom<=filterBounds.footerTop+1 && filterBounds.footerBottom<=filterBounds.height,'Hotspot filter header and actions stay visible')
  await page.screenshot({animations:'disabled',path:resolve(evidence,'hotspot-filter-model-960.png')})
  await page.keyboard.press('Escape')
  assert.equal(await hotspotFilter.count(),1,'Escape closes filter menu before the dialog')
  await page.keyboard.press('ArrowDown')
  await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'listbox' && document.activeElement?.getAttribute('aria-label') === '筛选模型')
  assert.equal(await hotspotFilter.locator('.modal-scroll-body').evaluate(el=>el.scrollTop),0,'Keyboard menu opening also preserves dialog scroll')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await page.goto('http://127.0.0.1:5176/?ui-fixtures=1#/providers')
  assert.equal(await page.locator('.work-bar').count(), 0, 'A prior creation stage is not shown on AI service settings')
  const providerSelect = page.locator('.provider-select').first()
  await providerSelect.waitFor()
  await providerSelect.focus()
  await page.keyboard.press('Enter')
  assert.equal(await providerSelect.getAttribute('aria-pressed'), 'true', 'Provider selection works with the keyboard')
  await page.screenshot({animations:'disabled',path:resolve(evidence,'provider-selection-960.png')})
  await page.getByRole('button',{name:'文章创作',exact:true}).click()
  await page.locator('.article-markdown-editor').waitFor()
  await page.goto('http://127.0.0.1:5176/?ui-fixtures=1#/prompts')
  await page.getByRole('button', {name:'提示词默认模型',exact:true}).waitFor()
  await page.screenshot({animations: 'disabled', path:resolve(evidence,'prompts-960.png')})
  // Browser fixtures only: add a distinct model to verify prompt routing and manual override.
  await page.evaluate(async () => {
    const boot = await window.moliu.app.bootstrap()
    const provider = boot.providers[0]
    provider.models.push({...provider.models[0], id:'binding-test', modelId:'binding-test', displayName:'提示词绑定测试模型', isDefault:false})
    const original = window.moliu.prompts.list
    window.moliu.prompts.list = async () => (await original()).map(def => def.key === 'article.generate' ? {...def, modelBinding:{providerId:provider.id,modelId:'binding-test'}} : def)
  })
  await page.getByRole('button', {name:'文章创作',exact:true}).click()
  await page.locator('.article-markdown-editor').waitFor()
  await page.getByRole('button', {name:'新建草稿',exact:true}).click()
  const composer = page.getByRole('dialog', {name:'新建草稿',exact:true})
  const materialSearch = composer.getByPlaceholder('搜索素材标题')
  await composer.locator('.material-picker-list label').first().waitFor()
  await materialSearch.click()
  await materialSearch.fill('不存在的素材')
  await composer.getByText('没有匹配的素材').waitFor()
  await materialSearch.clear()
  await composer.locator('.material-picker-list label').first().waitFor()
  const model = composer.getByRole('button', {name:'模型',exact:true})
  await model.getByText('提示词绑定测试模型', {exact:true}).waitFor()
  await model.click()
  const popoverGeometry = await page.locator('.select-popover').evaluate(el => {
    const r = el.getBoundingClientRect()
    return {left:r.left,right:r.right,bottom:r.bottom,width:r.width,viewport:innerWidth,height:innerHeight}
  })
  assert.ok(popoverGeometry.left >= 0 && popoverGeometry.right <= popoverGeometry.viewport && popoverGeometry.bottom <= popoverGeometry.height, 'Model dropdown stays within viewport')
  assert.ok(popoverGeometry.width < 400, 'Dropdown does not stretch to viewport right edge')
  const listbox = page.getByRole('listbox')
  await listbox.waitFor()
  assert.equal(await listbox.evaluate(el => el === document.activeElement), true, 'Short listbox receives keyboard focus')
  await page.keyboard.press('Home')
  const firstActive = await listbox.getAttribute('aria-activedescendant')
  await page.keyboard.press('End')
  const lastActive = await listbox.getAttribute('aria-activedescendant')
  assert.notEqual(lastActive, firstActive, 'Home and End move the active option')
  await page.keyboard.press('Enter')
  await model.waitFor({state:'visible'})
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '模型')
  assert.equal(await model.evaluate(el => el === document.activeElement), true, 'Selecting with keyboard restores trigger focus')
  await model.click()
  await page.getByRole('option', {name:/演示模型/}).click()
  await model.getByText('演示模型', {exact:true}).waitFor()
  await page.keyboard.press('Escape')
  await page.goto('http://127.0.0.1:5176/?ui-fixtures=1#/topics')
  // 2026-11-03 数量改为分段直选控件，向上展开行为改用同页「模型」下拉验证
  const countSelect = page.getByRole('button', {name:'模型',exact:true})
  await countSelect.waitFor()
  await countSelect.evaluate(el => {
    // Pin the real trigger near the viewport edge to exercise the upward case
    // independently of page scroll limits and other responsive layout changes.
    Object.assign(el.style, {position:'fixed',bottom:'35px',left:'260px',width:'220px',zIndex:'100'})
  })
  await countSelect.click()
  await page.locator('.select-popover').waitFor()
  await page.waitForTimeout(250) // allow the entrance transform to finish
  const gap = await countSelect.evaluate(el => {
    const trigger = el.getBoundingClientRect()
    const menu = document.querySelector('.select-popover').getBoundingClientRect()
    return {above:menu.bottom <= trigger.top, gap:trigger.top - menu.bottom, top:menu.top}
  })
  assert.ok(gap.above && gap.top >= 0 && Math.abs(gap.gap - 6) < 2, `Upward menu stays attached to its trigger: ${JSON.stringify(gap)}`)
  await page.screenshot({animations:'disabled',path:resolve(evidence,'topics-upward-select-960.png')})
  await page.keyboard.press('Escape')
  await page.locator('main').evaluate(el => { el.scrollTop = el.scrollHeight })
  await page.getByRole('button', {name:'提示词',exact:true}).click()
  await page.locator('.prompts-page').waitFor()
  assert.equal(await page.locator('main').evaluate(el => el.scrollTop), 0, 'Switching page resets the main scroll position')
  const routes = {
    home: '创作台', accounts: '账号定位', hotspots: '热点洞察', topics: '选题生成',
    frameworks: '内容框架', articles: '文章创作', reviews: '内容评审', visuals: '智能配图',
    layouts: '文章排版', publishing: '发布管理', materials: '素材库', providers: '模型配置',
    prompts: '提示词', data: '数据与备份'
  }
  for (const [width,height] of [[1440,900],[1280,1024],[1180,720],[960,640]]) {
    await page.setViewportSize({width,height})
    for (const [route, title] of Object.entries(routes)) {
      await page.goto(`http://127.0.0.1:5176/?ui-fixtures=1#/${route}`)
      const header = page.locator('#main > .page > .page-intro')
      await header.getByRole('heading', { level: 1, name: title, exact: true }).waitFor()
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth), `${route} at ${width}px must not overflow horizontally`)
      assert.equal(await header.locator('h1').count(), 1, `${route}: one shared page title`)
      const shell = await header.evaluate(el => {
        const main = el.closest('main')
        const tools = document.querySelector('.sidebar-tools')
        const nav = document.querySelector('.navigation')
        const firstTop = el.getBoundingClientRect().top
        main.scrollTo({ top: 120, behavior: 'instant' })
        const scrolledTop = el.getBoundingClientRect().top
        main.scrollTo({ top: 0, behavior: 'instant' })
        return {
          headerFixed: Math.abs(firstTop - scrolledTop) < 2,
          footerVisible: tools.getBoundingClientRect().bottom <= innerHeight + 1,
          navAboveFooter: nav.getBoundingClientRect().bottom <= tools.getBoundingClientRect().top + 1
        }
      })
      assert.ok(shell.headerFixed && shell.footerVisible && shell.navAboveFooter, `${route}: fixed header and sidebar tools at ${width}×${height}`)
      if (route === 'home') {
        const home = await page.locator('.home-page').evaluate(el => {
          const box = selector => el.querySelector(selector).getBoundingClientRect()
          const main = el.closest('main').getBoundingClientRect()
          const grid = box('.home-studio-grid')
          const work = box('.home-studio-main')
          const other = box('.home-studio-aside')
          return {
            left: grid.left - main.left,
            right: main.right - grid.right,
            top: grid.top - box('.page-intro').bottom,
            split: other.top < work.bottom ? other.left - work.right : other.top - work.bottom
          }
        })
        assert.ok(Object.values(home).every(gap => gap >= 0 && gap <= 13), `Compact workbench gaps: ${JSON.stringify(home)}`)
        assert.equal(await page.locator('.account-chip').evaluate(el => el.offsetWidth), await page.locator('.account-menu').evaluate(el => el.clientWidth), 'Account name trigger fills the sidebar tool width')
      }
      if (route === 'visuals') {
        assert.equal(await header.locator('.page-intro-views').count(), 0, 'Visual studio has no mode switch')
      }
      if (['hotspots', 'topics'].includes(route)) {
        const geometry = await header.evaluate(el => {
          const title = el.querySelector('h1').getBoundingClientRect()
          const views = el.querySelector('.page-intro-views')
          const tabs = views.firstElementChild.getBoundingClientRect()
          const actions = views.querySelector('.page-intro-secondary-actions')?.getBoundingClientRect()
          const selected = views.querySelector('[aria-selected="true"],[aria-pressed="true"]')
          return {
            canvas: getComputedStyle(el).backgroundColor === 'rgb(237, 241, 236)',
            tabsBelow: tabs.top >= title.bottom,
            actionsBelow: !actions || actions.top >= title.bottom,
            activeMark: selected && getComputedStyle(selected).borderBottomWidth === '2px'
          }
        })
        assert.ok(geometry.canvas && geometry.tabsBelow && geometry.actionsBelow && geometry.activeMark, `${route}: shared two-row header at ${width}×${height}`)
      }
      if (route === 'home' && width === 960) {
        const tools = page.locator('.sidebar-tools')
        const account = tools.locator('.account-chip')
        await account.click()
        const menu = tools.getByRole('menu', {name:'切换当前账号'})
        await menu.waitFor()
        const above = await menu.evaluate(el => el.getBoundingClientRect().bottom <= el.previousElementSibling.getBoundingClientRect().top)
        assert.ok(above, 'Account menu opens above the footer')
        const widths = await menu.evaluate(el => [el.offsetWidth, el.previousElementSibling.offsetWidth])
        assert.equal(widths[0], widths[1], 'Account menu and trigger have equal widths')
        await page.keyboard.press('Escape')
        assert.equal(await account.evaluate(el => el === document.activeElement), true, 'Account menu restores focus')
        assert.equal(await tools.getByRole('button', {name:'重载应用'}).count(), 1)
        await tools.getByRole('button', {name:'生成任务'}).click()
        await page.getByRole('dialog', {name:'生成任务'}).waitFor()
        await page.keyboard.press('Escape')
      }
      if (route === 'visuals' && width <= 1000) {
        const geometry = await page.locator('.visual-studio-workflow').evaluate(el => {
          const settings = el.querySelector('.studio-config-column').getBoundingClientRect()
          const content = el.querySelector('.studio-flow-content').getBoundingClientRect()
          const action = el.querySelector('.studio-plan-settings .button.primary').getBoundingClientRect()
          return { settingsBottom: settings.bottom, contentTop: content.top, actionBottom: action.bottom }
        })
        assert.ok(geometry.actionBottom <= geometry.settingsBottom + 1 && geometry.settingsBottom <= geometry.contentTop + 1, `Visual settings and preview do not overlap: ${JSON.stringify(geometry)}`)
      }
      if (route === 'accounts') {
        const accountCard = page.locator('.account-card').first()
        await accountCard.locator('.account-card-select').focus()
        assert.equal(await accountCard.locator('.account-card-actions').evaluate(el => getComputedStyle(el).opacity), '1', 'Keyboard focus reveals account actions')
        await accountCard.locator('.account-card-select').blur()
        const accountLayout = await accountCard.evaluate(el => {
          const card = el.getBoundingClientRect()
          const actions = el.querySelector('.account-card-actions').getBoundingClientRect()
          const title = el.querySelector('h3').getBoundingClientRect()
          return {inside:actions.right <= card.right + 1 && title.right <= card.right + 1, separated:title.right <= actions.left + 1 || title.bottom <= actions.top + 1}
        })
        assert.ok(accountLayout.inside && accountLayout.separated, 'Account actions do not overlap the account name')
        if (width === 1440) {
          const context = page.locator('.account-context-details')
          await context.locator(':scope > summary').click()
          await context.getByText('结构预览', {exact:true}).waitFor()
          const versions = context.locator('.account-version-row')
          assert.ok(await versions.count() > 0, 'Account versions remain accessible')
          assert.equal(await context.locator('.account-version-row[aria-pressed="true"]').count(), 1, 'Current account version is indicated')
          const currentIndex = await versions.evaluateAll(items => items.findIndex(item => item.getAttribute('aria-pressed') === 'true'))
          const olderIndex = await versions.evaluateAll(items => items.findIndex(item => item.getAttribute('aria-pressed') === 'false'))
          if (olderIndex >= 0) {
            await versions.nth(olderIndex).click()
            assert.equal(await versions.nth(olderIndex).getAttribute('aria-pressed'), 'true', 'An earlier account version can be viewed')
            await versions.nth(currentIndex).click()
          }
          await context.locator(':scope > summary').click()
        }
      }
      if (route === 'hotspots') {
        assert.equal(await page.locator('.hotspot-hero-actions').getByRole('button', {name: /微博授权|微博登录/}).count(), 0)
        const row = page.locator('.hot-item-list li').first()
        await row.waitFor()
        const columns = await row.evaluate(el => {
          const box = el.getBoundingClientRect()
          const heat = el.querySelector('.hot-value').getBoundingClientRect()
          const favorite = el.querySelector('.hot-favorite-button').getBoundingClientRect()
          return {heatVisible:heat.width > 0, aligned:heat.right <= favorite.left + 1, contained:favorite.right <= box.right + 1}
        })
        assert.ok(columns.heatVisible && columns.aligned && columns.contained, 'Heat and bookmark remain visible in one row')
      }
      if (route === 'topics') {
        const cardLayout = await page.locator('.topic-card').first().evaluate(el => {
          const header = el.querySelector('header').getBoundingClientRect()
          const title = el.querySelector('.topic-card-title').getBoundingClientRect()
          const actions = el.querySelector('.topic-card-actions').getBoundingClientRect()
          const card = el.getBoundingClientRect()
          return {headerBottom:header.bottom,titleTop:title.top,actionsRight:actions.right,cardRight:card.right}
        })
        assert.ok(cardLayout.titleTop >= cardLayout.headerBottom && cardLayout.titleTop - cardLayout.headerBottom < 40 && cardLayout.actionsRight <= cardLayout.cardRight, 'Topic controls and title remain aligned')
      }
      await page.screenshot({animations:'disabled',path:resolve(evidence,`${route}-${width}.png`)})
      if (route === 'home' && width === 1280) {
        const pending = page.locator('.home-pending')
        await pending.getByRole('button', {name:'查看',exact:true}).click()
        await page.getByRole('dialog', {name:'生成任务'}).waitFor()
        await page.keyboard.press('Escape')
        await pending.getByRole('button', {name:'打开',exact:true}).click()
        await page.waitForFunction(() => location.hash.startsWith('#/articles'))
      }
      if (['frameworks','articles','publishing','providers'].includes(route)) {
        await page.locator('#main').evaluate(el=>{el.style.scrollBehavior='auto';el.scrollTop=el.scrollHeight})
        await page.waitForTimeout(250)
        await page.screenshot({animations:'disabled',path:resolve(evidence,`${route}-${width}-bottom.png`)})
      }
    }
  }
  for (const [width, height] of [[1280,1024],[960,640]]) {
    await page.setViewportSize({width, height})
    await page.goto('http://127.0.0.1:5176/?ui-fixtures=1#/layouts?articleId=ui-article')
    await page.locator('.layout-version-item').first().click()
    await page.locator('iframe[title="公众号排版预览"]').waitFor()
    await page.getByText('选择文章', {exact:true}).waitFor()
    await page.getByText('发布平台', {exact:true}).waitFor()
    await page.getByText('排版模板', {exact:true}).waitFor()
    await page.getByRole('button', {name:'文章',exact:true}).click()
    await page.getByRole('listbox').waitFor()
    await page.keyboard.press('Escape')
    const layoutGeometry = await page.locator('.layout-workbench').evaluate(el => {
      const board = el.getBoundingClientRect()
      const versions = el.querySelector('.layout-versions').getBoundingClientRect()
      const preview = el.querySelector('.layout-preview-pane').getBoundingClientRect()
      return {boardWidth:board.width,previewWidth:preview.width,versionsBottom:versions.bottom,previewTop:preview.top}
    })
    assert.ok(layoutGeometry.previewWidth >= layoutGeometry.boardWidth - 2 && layoutGeometry.versionsBottom <= layoutGeometry.previewTop + 1, `Layout versions stay above a full-width preview at ${width}px: ${JSON.stringify(layoutGeometry)}`)
    assert.equal(await page.locator('.layout-version-item[aria-pressed="true"]').count(), 1, 'Selected layout version is indicated')
    await page.screenshot({animations:'disabled',path:resolve(evidence,`layout-populated-${width}.png`)})
    const more = page.locator('.layout-more-actions')
    // Prior article editing probes deliberately leave a local unsaved draft. The
    // delivery gate must hide all delivery tools until the article is saved or
    // the user explicitly discards the draft. On this synthetic sample only,
    // discard through the normal UI to continue checking the menu/focus path.
    const savedGate = page.locator('.saved-version-gate')
    if (await savedGate.isVisible()) {
      assert.equal(await more.count(), 0, 'Unsaved article must not expose old delivery actions')
      assert.equal(await page.getByRole('button', { name: /去发布/ }).count(), 0, 'Unsaved article must not expose publish action')
      await savedGate.getByRole('button', { name: '放弃修改', exact: true }).click()
      await page.getByRole('dialog', { name: '放弃修改' }).getByRole('button', { name: '放弃修改', exact: true }).click()
      await savedGate.waitFor({ state: 'hidden' })
      // Draft resolution refreshes the article context and may return to live
      // preview. Deliberately re-select the current saved layout before testing
      // its delivery menu; never infer that a live preview is publishable.
      await page.locator('.layout-version-item').first().click()
      await page.locator('iframe[title="公众号排版预览"]').waitFor()
    }
    await more.locator('summary').focus()
    await page.keyboard.press('Enter')
    await more.getByRole('button', {name:'复制图文（带格式）'}).waitFor()
    await page.keyboard.press('Escape')
    assert.equal(await more.evaluate(el => el.open), false, 'Escape closes layout actions')
    await page.locator('.layout-preview-info > summary').click()
    await page.getByRole('button', {name:'删除排版稿'}).waitFor()
    await page.locator('.layout-preview-info > summary').click()
  }
  for (const [width, height] of [[1280,1024],[960,640]]) {
    await page.setViewportSize({width, height})
    await page.goto('http://127.0.0.1:5176/?ui-fixtures=1#/reviews?articleId=ui-article')
    await page.locator('.review-problem').waitFor()
    await page.screenshot({animations:'disabled',path:resolve(evidence,`review-populated-${width}.png`)})
    const pageMenu = page.locator('.page-intro .review-more-actions')
    await pageMenu.locator('summary').focus()
    await page.keyboard.press('Enter')
    await pageMenu.getByRole('button', {name:'导入评审'}).waitFor()
    await pageMenu.getByRole('button', {name:'导入评审'}).click()
    const reviewImport = page.getByRole('dialog', {name:'导入评审'})
    await reviewImport.waitFor()
    await reviewImport.locator('textarea[name="importContent"]').waitFor()
    await page.waitForFunction(() => document.activeElement?.matches('textarea[name="importContent"]'))
    await page.keyboard.press('Escape')
    await reviewImport.waitFor({state:'hidden'})
    const taskMenu = page.locator('.review-task-more').first()
    await taskMenu.locator('summary').focus()
    await page.keyboard.press('Enter')
    await taskMenu.getByRole('button', {name:'手动加问题'}).waitFor()
    assert.equal(await taskMenu.getByRole('button', {name:'全部忽略'}).isDisabled(), true, 'Ignoring is disabled when no problems are adopted')
    await page.keyboard.press('Escape')
    assert.equal(await taskMenu.evaluate(el => el.open), false, 'Escape closes per-review actions')
  }
  for (const [width, height] of [[1280,1024],[960,640]]) {
    await page.setViewportSize({width, height})
    await page.goto('http://127.0.0.1:5176/?ui-fixtures=1#/publishing?articleId=ui-article')
    await page.locator('.delivery-preview').waitFor()
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Publishing at ${width}px does not overflow horizontally`)
    if (width <= 1100) {
      const layout = await page.locator('.publication-workspace').evaluate(el => {
        const channel = el.querySelector('.publish-channel').getBoundingClientRect()
        const main = el.querySelector('.publication-main-column').getBoundingClientRect()
        return {channelBottom: channel.bottom, mainTop: main.top}
      })
      assert.ok(layout.channelBottom <= layout.mainTop + 1, `Narrow publishing places connection before delivery: ${JSON.stringify(layout)}`)
    }
    await page.screenshot({animations:'disabled',path:resolve(evidence,`publishing-populated-${width}.png`)})
    const details = page.locator('.delivery-extra')
    if (!(await details.evaluate(el => el.open))) await details.locator(':scope > summary').click()
    await page.locator('textarea[name="digest"]').waitFor()
    await page.getByRole('button', {name:'导入自己的封面'}).waitFor()
    await page.locator('iframe[title="公众号手机预览"]').waitFor()
    await details.locator('input[name="thumbMediaId"]').waitFor()
    const menu = page.locator('.delivery-more-actions')
    await menu.locator('summary').focus()
    await page.keyboard.press('Enter')
    await menu.getByRole('button', {name:'预览小绿书'}).waitFor()
    await page.keyboard.press('Escape')
    assert.equal(await menu.evaluate(el => el.open), false, 'Escape closes delivery actions')
    assert.equal(await menu.locator('summary').evaluate(el => el === document.activeElement), true, 'Delivery menu restores focus')
  }
  await page.goto('http://127.0.0.1:5176/#/home')
  const guide = page.getByRole('dialog', {name:'从哪里开始创作？'})
  await guide.waitFor()
  await guide.getByRole('button', {name:'直接写草稿'}).click()
  await page.locator('.article-markdown-editor:enabled').waitFor()
  assert.equal(await page.getByRole('dialog', {name:'导入现成文章'}).count(), 0, 'Blank start goes straight to writing')
  assert.equal(await page.evaluate(() => location.hash), '#/articles', 'The one-shot blank request was consumed')
  assert.equal(await page.evaluate(async () => (await window.moliu.articles.listSummaries()).total), 1, 'StrictMode must not create two drafts')
  assert.match(await page.locator('.article-markdown-editor').inputValue(), /^# 未命名文章/)
  assert.equal(await page.evaluate(() => localStorage.getItem('moliu:first-creation-guide:v1')), 'done', 'First-creation choice persists')
  assert.deepEqual(errors, [])
  console.log('UI layout smoke passed: 14 routes × 4 sizes, article drawer/focus, scroll-frame dialogs, prompt model binding, manual override, dropdown boundaries and route scroll reset')
} finally {
  await browser?.close()
  server.kill()
}

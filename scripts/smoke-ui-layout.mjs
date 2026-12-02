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
    await page.waitForTimeout(500)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'No horizontal page overflow')
    if (width === 960) {
      assert.equal(await page.locator('.article-workbench > aside').count(), 0, 'Compact workspace does not put article library before editor')
      const toggle = page.getByRole('button', {name: /切换文章/})
      await toggle.click()
      const library = page.getByRole('dialog', {name: /文章库/})
      await library.waitFor()
      await library.getByRole('button', {name: /草稿/}).first().waitFor()
      await page.screenshot({animations: 'disabled', path:resolve(evidence,'article-library-960.png')})
      await page.keyboard.press('Escape')
      assert.equal(await page.getByRole('dialog').count(), 0)
      assert.equal(await toggle.evaluate(el => el === document.activeElement), true, 'Drawer restores focus to switch button')
    }
    await page.screenshot({animations: 'disabled', path:resolve(evidence,`articles-${width}.png`)})
  }
  await page.goto('http://127.0.0.1:5176/?ui-fixtures=1#/articles')
  await page.locator('.article-markdown-editor').waitFor()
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
  for (const [route, name] of [['frameworks','编辑模板'],['materials','添加文字'],['articles','导入现成稿']]) {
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
  await page.getByRole('button', {name:'任务中心',exact:true}).click()
  assert.equal(await page.getByRole('dialog').locator('.modal-scroll-body').count(), 1)
  await page.keyboard.press('Escape')
  await page.goto('http://127.0.0.1:5176/?ui-fixtures=1#/reviews')
  await page.getByRole('button', {name:'评审角色',exact:true}).click()
  const roleDialog = page.getByRole('dialog')
  await roleDialog.getByRole('button', {name:'评审角色模型',exact:true}).waitFor()
  assert.equal(await roleDialog.locator('.modal-scroll-body').count(), 1)
  await roleDialog.locator('.modal-scroll-body').evaluate(el=>{el.scrollTop=el.scrollHeight})
  await page.screenshot({animations:'disabled',path:resolve(evidence,'review-role-model-960.png')})
  await page.keyboard.press('Escape')
  await page.goto('http://127.0.0.1:5176/?ui-fixtures=1#/topics')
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
  await page.goto('http://127.0.0.1:5176/?ui-fixtures=1#/visuals')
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
  await page.keyboard.press('Escape')
  await page.goto('http://127.0.0.1:5176/?ui-fixtures=1#/topics')
  await page.getByRole('button', {name:'导入',exact:true}).click()
  const importDialog = page.getByRole('dialog', {name:'导入选题'})
  await importDialog.getByRole('tab', {name:'粘贴内容'}).click()
  const formatSelect = importDialog.getByRole('button', {name:'内容格式'})
  await formatSelect.click()
  await page.getByRole('listbox', {name:'内容格式'}).waitFor()
  await page.screenshot({animations:'disabled',path:resolve(evidence,'import-format-menu-960.png')})
  await page.keyboard.press('Tab')
  assert.equal(await importDialog.locator('textarea[name="importContent"]').evaluate(el => el === document.activeElement), true, 'Tab from a portalled menu advances within the dialog')
  assert.equal(await page.locator('.select-popover').count(), 0, 'Tab closes the menu')
  await formatSelect.click()
  await page.getByRole('option', {name:'CSV',exact:true}).click()
  assert.equal(await formatSelect.innerText(), 'CSV', 'Import format selection updates the trigger')
  await page.keyboard.press('Escape')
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
  await page.getByRole('button',{name:'平台设置',exact:true}).click()
  const sourceDialog=page.getByRole('dialog',{name:'管理热榜平台'})
  await sourceDialog.locator('.source-manager-list article').first().waitFor()
  await sourceDialog.locator('.source-manager-list').evaluate(el=>{el.scrollTop=el.scrollHeight})
  const sourceBounds=await sourceDialog.evaluate(el=>{const box=el.getBoundingClientRect();const head=el.querySelector('header').getBoundingClientRect();const list=el.querySelector('.source-manager-list').getBoundingClientRect();const foot=el.querySelector('footer').getBoundingClientRect();return {top:box.top,bottom:box.bottom,headBottom:head.bottom,listTop:list.top,listBottom:list.bottom,footerTop:foot.top,footerBottom:foot.bottom,height:innerHeight}})
  assert.ok(sourceBounds.top>=0 && sourceBounds.bottom<=sourceBounds.height && sourceBounds.headBottom<=sourceBounds.listTop && sourceBounds.listBottom<=sourceBounds.footerTop+1, `Platform manager controls fit: ${JSON.stringify(sourceBounds)}`)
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
  await page.evaluate(() => {
    window.moliu.providers.logs = async () => Array.from({length:30}, (_, i) => ({id:String(i),model:`模型 ${i}`,latencyMs:1200,success:false,errorKind:'NetworkError',errorMessage:'连接失败：' + '详细错误信息'.repeat(40),createdAt:'2026-10-30T00:00:00Z'}))
  })
  await page.locator('.provider-list-column > .section-heading').getByRole('button',{name:'调用日志'}).click()
  const logsDialog = page.getByRole('dialog',{name:'调用日志 · 全部连接'})
  await logsDialog.locator('.provider-log-row').first().waitFor()
  await logsDialog.locator('.provider-logs-list').evaluate(el => {el.scrollTop=el.scrollHeight})
  const logsGeometry = await logsDialog.evaluate(el => {const h=el.querySelector('header').getBoundingClientRect();const list=el.querySelector('.provider-logs-list').getBoundingClientRect();const box=el.getBoundingClientRect();return {headerTop:h.top,headerBottom:h.bottom,listTop:list.top,bottom:box.bottom,height:innerHeight}})
  assert.ok(logsGeometry.headerTop >= 0 && logsGeometry.headerBottom <= logsGeometry.listTop + 1 && logsGeometry.bottom <= logsGeometry.height, 'Log header remains visible above the scrollable list')
  await page.screenshot({animations:'disabled',path:resolve(evidence,'provider-logs-long-960.png')})
  await page.keyboard.press('Escape')
  await page.getByRole('button',{name:'文章创作',exact:true}).click()
  await page.locator('.work-bar').waitFor()
  assert.match(await page.locator('.work-bar').innerText(), /正文/, 'Returning to the work restores its current context')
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
  await page.getByRole('button', {name:'新建草稿',exact:true}).click()
  const composer = page.getByRole('dialog', {name:'新建草稿',exact:true})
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
  const routes = ['home','accounts','hotspots','topics','frameworks','articles','reviews','visuals','layouts','publishing','materials','providers','prompts','data']
  for (const [width,height] of [[1440,900],[1180,720],[960,640]]) {
    await page.setViewportSize({width,height})
    for (const route of routes) {
      await page.goto(`http://127.0.0.1:5176/?ui-fixtures=1#/${route}`)
      await page.locator('#main').waitFor()
      await page.waitForTimeout(500)
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth), `${route} at ${width}px must not overflow horizontally`)
      if (route === 'accounts') {
        const accountLayout = await page.locator('.account-card').first().evaluate(el => {
          const head = el.querySelector('.account-card-head').getBoundingClientRect()
          const badges = el.querySelector('.account-badges').getBoundingClientRect()
          const title = el.querySelector('h3').getBoundingClientRect()
          return {inside:badges.right <= head.right + 1 && title.right <= head.right + 1, separated:title.right <= badges.left + 1 || title.bottom <= badges.top + 1}
        })
        assert.ok(accountLayout.inside && accountLayout.separated, 'Account badges do not overlap the account name')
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
      if (['frameworks','articles','publishing','providers'].includes(route)) {
        await page.locator('#main').evaluate(el=>{el.style.scrollBehavior='auto';el.scrollTop=el.scrollHeight})
        await page.waitForTimeout(250)
        await page.screenshot({animations:'disabled',path:resolve(evidence,`${route}-${width}-bottom.png`)})
      }
    }
  }
  await page.goto('http://127.0.0.1:5176/#/home')
  const guide = page.getByRole('dialog', {name:'从哪里开始创作？'})
  await guide.waitFor()
  await guide.getByRole('button', {name:'直接写草稿'}).click()
  await page.getByRole('dialog', {name:'导入现成文章'}).getByRole('button', {name:'从空白稿开始写'}).waitFor()
  assert.equal(await page.evaluate(() => localStorage.getItem('moliu:first-creation-guide:v1')), 'done', 'First-creation choice persists')
  assert.deepEqual(errors, [])
  console.log('UI layout smoke passed: 14 routes × 3 sizes, article drawer/focus, scroll-frame dialogs, prompt model binding, manual override, dropdown boundaries and route scroll reset')
} finally {
  await browser?.close()
  server.kill()
}

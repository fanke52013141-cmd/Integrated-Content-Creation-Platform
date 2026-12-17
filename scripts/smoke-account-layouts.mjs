import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import electronPath from 'electron'
import assert from 'node:assert/strict'
import { electron } from './lib/electron-test.mjs'
import { capture } from './lib/evidence.mjs'

const root = await mkdtemp(join(tmpdir(), 'moliu-account-layout-smoke-'))
const executablePath = process.env.MOLIU_EXECUTABLE ? resolve(process.env.MOLIU_EXECUTABLE) : electronPath
const app = await electron.launch({ executablePath, args: process.env.MOLIU_EXECUTABLE ? [] : ['.'], env: { ...process.env, MOLIU_USER_DATA_DIR: root } })
const internal = process.env.RENDERER_VITE_LAYOUT_STUDIO === 'internal'

async function verifyInternalDesigner(page, account) {
  const templateSection = (name) => page.getByRole('group', { name: '模板编辑分类' }).getByRole('button', { name, exact: true })
  const openDesigner = async () => {
    await page.getByRole('button', { name: '账号定位', exact: true }).first().click()
    await page.getByRole('button', { name: '查看 统一版式测试号' }).click()
    await page.getByRole('tab', { name: '公众号版式' }).click()
    await templateSection('文章结构').click()
    await page.getByPlaceholder('例如：栏目定位、作者说明或内容提示').waitFor().catch(async error => {
      console.error(await page.locator('.account-layout-panel').innerText().catch(() => '版式面板不可见'))
      throw error
    })
  }
  await openDesigner()
  if ((await page.evaluate(() => window.moliu.articles.list())).length) throw new Error('Test must start with zero articles')
  await page.getByRole('button', { name: '从基础版式新建', exact: true }).click()
  await page.getByRole('button', { name: '上移固定文末署名', exact: true }).click()
  await page.getByPlaceholder('例如：栏目定位、作者说明或内容提示').fill('每周与你分享可靠的知识')
  await templateSection('标题').click()
  await page.getByRole('button',{name:'二级标题样式',exact:true}).click()
  await mkdir(resolve('artifacts/layout-audit'), {recursive:true})
  await capture(page,{path:resolve('artifacts/layout-audit/heading-menu.png')})
  await page.getByRole('option',{name:'底部分隔线',exact:true}).click()
  await templateSection('引用与卡片').click()
  await page.getByRole('button',{name:'引用样式',exact:true}).click()
  await capture(page,{path:resolve('artifacts/layout-audit/quote-menu.png')})
  await page.keyboard.press('Escape')
  await templateSection('正文').click()
  await page.getByRole('button',{name:'正文字体',exact:true}).click()
  await capture(page,{path:resolve('artifacts/layout-audit/font-menu.png')})
  await page.keyboard.press('Escape')
  // 宽度是 iframe 内的可读区域，不能用带纸边的外框代替，也不能被滚动条占用。
  const previewFrame = page.locator('.account-layout-preview .layout-preview-frame')
  await previewFrame.waitFor()
  for (const [label, width] of [['宽屏 430px', 430], ['标准 375px', 375], ['窄屏 320px', 320]]) {
    await page.getByRole('button', { name: '近似设备宽度', exact: true }).click()
    if (width === 430) await capture(page, { path: resolve('artifacts/layout-audit/device-menu.png') })
    await page.getByRole('option', { name: label, exact: true }).click()
    const actual = await previewFrame.evaluate(el => el.contentDocument.body.clientWidth)
    if (actual !== width) throw new Error(`设备宽度应为 ${width}px，正文实际为 ${actual}px`)
  }
  await page.getByLabel('正文字号', { exact: true }).fill('17')
  const frame = page.frameLocator('iframe[title="统一版式测试号公众号版式设计预览"]')
  await frame.getByText('每周与你分享可靠的知识', { exact: true }).waitFor()
  await frame.locator('h2').first().waitFor()
  await page.waitForFunction(() => {
    const frame = document.querySelector('iframe[title="统一版式测试号公众号版式设计预览"]')
    return frame?.contentDocument?.querySelector('h2')?.getAttribute('style')?.includes('border-bottom: 2px')
  })
  await frame.locator('img').waitFor()
  const image = await frame.locator('img').evaluate(async (img) => {
    try { await img.decode() } catch { /* assertion reports failure */ }
    return { src: img.getAttribute('src'), width: img.naturalWidth, alt: img.alt }
  })
  if (!image.src?.startsWith('data:image/png;') || !image.width || !image.alt) throw new Error(`Sample image or alt failed: ${JSON.stringify(image)}`)
  const headerStyle = await frame.locator('.mly-brand-header,section').filter({ hasText: '每周与你分享可靠的知识' }).first().getAttribute('style')
  if (!headerStyle?.includes('border-left')) throw new Error('Preview sanitizer removed brand header styling')
  await frame.locator('h2').first().click()
  if (await templateSection('标题').getAttribute('aria-pressed') !== 'true') throw new Error('点击标题未切换到相应的版式设置')
  await templateSection('文章结构').click()
  await page.getByRole('button', { name: '保存草稿', exact: true }).click()
  await page.getByText('版式草稿已保存，后续文章仍沿用当前启用版本').waitFor()
  if (await page.evaluate((id) => window.moliu.layouts.getAccountDefault(id, 'wechat'), account.id)) throw new Error('Saving draft activated layout')

  // 编辑器未依赖文章，保存草稿后重进仍可继续；侧栏离开前的未保存编辑在本窗口恢复。
  await page.getByRole('button', { name: '文章排版', exact: true }).first().click()
  await openDesigner()
  if (await page.getByPlaceholder('例如：栏目定位、作者说明或内容提示').inputValue() !== '每周与你分享可靠的知识') throw new Error('Saved draft not recovered')
  await page.getByPlaceholder('例如：关注提示、版权说明或品牌落款').fill('独立作者 · 版权所有')
  await page.getByRole('button', { name: '文章排版', exact: true }).first().click()
  await openDesigner()
  if (await page.getByPlaceholder('例如：关注提示、版权说明或品牌落款').inputValue() !== '独立作者 · 版权所有') throw new Error('Local working edits lost across navigation')
  await page.getByRole('button', { name: '启用为新版本', exact: true }).click()
  await page.locator('.account-layout-heading').getByText(/当前启用 V1/).waitFor()

  // 版式包经过实际保存/读取；导入仅改编辑区。
  const bundlePath = join(root, 'layout.json')
  await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }) }, bundlePath)
  await page.getByRole('button', { name: '导出当前参数', exact: true }).click()
  await page.getByText(`版式包已导出：${bundlePath}`, { exact: true }).waitFor()
  const bundle = JSON.parse(await readFile(bundlePath, 'utf8'))
  if (bundle.styleConfig.brandFooterText !== '独立作者 · 版权所有') throw new Error('Preset export lost brand copy')
  if (bundle.styleConfig.sectionOrder?.join(',') !== 'brandHeader,title,body,brandFooter,references') throw new Error('Preset export lost template section order')
  bundle.styleConfig.brandFooterText = '导入后的署名'
  await writeFile(bundlePath, JSON.stringify(bundle), 'utf8')
  await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }) }, bundlePath)
  await page.getByRole('button', { name: '导入版式包', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('textarea[placeholder="例如：关注提示、版权说明或品牌落款"]')?.value === '导入后的署名')
  const activeBefore = await page.evaluate((id) => window.moliu.layouts.getAccountDefault(id, 'wechat'), account.id)
  if (activeBefore?.versionNumber !== 1) throw new Error('Import unexpectedly changed active version')
  await page.getByRole('button', { name: '已启用 V1', exact: true }).click()
  await frame.getByText('独立作者 · 版权所有', { exact: true }).waitFor()
  await page.getByRole('button', { name: '正在编辑', exact: true }).click()
  await frame.getByText('导入后的署名', { exact: true }).waitFor()
  await page.getByRole('button', { name: '启用为新版本', exact: true }).click()
  await page.locator('.account-layout-heading').getByText(/当前启用 V2/).waitFor()

  await page.locator('.account-layout-history > summary').filter({ hasText: /^我的模板$/ }).click()
  const library = page.getByRole('region', { name: '我的模板' })
  await page.getByPlaceholder('例如：关注提示、版权说明或品牌落款').fill('教程模板专属署名')
  await library.getByPlaceholder('例如：实操教程').fill('实操教程')
  await library.getByRole('button', { name: '另存为新模板' }).click()
  await page.getByText('模板「实操教程」已保存').waitFor()
  await library.getByRole('button', { name: '复制模板' }).click()
  await page.getByText('模板「实操教程 副本」已保存').waitFor()
  await library.getByRole('button', { name: '删除模板', exact: true }).click()
  await page.getByRole('dialog', { name: '删除模板？' }).getByRole('button', { name: '删除模板', exact: true }).click()
  await page.getByText('已删除模板', { exact: true }).waitFor()
  await library.getByRole('button', { name: '已保存模板' }).click()
  await page.getByRole('option', { name: '实操教程', exact: true }).click()
  await page.getByPlaceholder('例如：关注提示、版权说明或品牌落款').fill('临时编辑内容')
  await library.getByRole('button', { name: '载入编辑区' }).click()
  await page.getByRole('dialog', { name: '载入模板？' }).getByRole('button', { name: '载入模板', exact: true }).click()
  await frame.getByText('教程模板专属署名', { exact: true }).waitFor()
  const savedTemplates = await page.evaluate((id) => window.moliu.layouts.listAccountTemplates(id), account.id)
  if (savedTemplates.length !== 1 || savedTemplates[0].name !== '实操教程' || savedTemplates[0].styleConfig.brandFooterText !== '教程模板专属署名') throw new Error('Named template persistence failed')
  await page.getByPlaceholder('例如：关注提示、版权说明或品牌落款').fill('导入后的署名')

  const delivery = await page.evaluate(async (id) => {
    const article = await window.moliu.articles.save({ accountId: id, materialIds: [], manualOutline: '', status: 'draft', rawMarkdown: '# 正式交付文章\n\n## 一个小节\n\n正文内容。', source: 'manual' })
    const layout = await window.moliu.layouts.create({ articleId: article.id, platform: 'wechat' })
    return { article, layout }
  }, account.id)
  if (!delivery.layout.layoutVersionId || !delivery.layout.html.includes('导入后的署名') || delivery.layout.html.includes('<h1')) throw new Error('Account default was not used for new article')
  await page.getByRole('button', { name: '重新读取', exact: true }).click()
  await page.getByRole('button',{name:'预览内容',exact:true}).click()
  await page.getByRole('option',{name:'正式交付文章',exact:true}).click()
  await frame.getByText('正文内容。', { exact: true }).waitFor()
  await page.getByRole('button',{name:'预览内容',exact:true}).click()
  await page.getByRole('option',{name:'标准组件样稿',exact:true}).click()

  // 模拟另一个窗口启用新版本：当前窗口必须保留草稿并要求更新基准。
  await page.evaluate(async (id) => {
    const active = await window.moliu.layouts.getAccountDefault(id, 'wechat')
    await window.moliu.layouts.setAccountDefault({ accountId: id, platform: 'wechat', themeId: 'minimal', styleConfig: { brandFooterText: '另一窗口更新' }, expectedVersionId: active.id })
  }, account.id)
  await page.getByPlaceholder('例如：关注提示、版权说明或品牌落款').fill('保留本窗口编辑')
  await page.getByRole('button', { name: '启用为新版本', exact: true }).click()
  await page.getByRole('button', { name: '更新启用基准', exact: true }).waitFor()
  if (await page.getByPlaceholder('例如：关注提示、版权说明或品牌落款').inputValue() !== '保留本窗口编辑') throw new Error('Conflict lost user editing')
  await page.getByRole('button', { name: '更新启用基准', exact: true }).click()
  await page.getByRole('button', { name: '启用为新版本', exact: true }).click()
  await page.locator('.account-layout-heading').getByText(/当前启用 V4/).waitFor()
  const oldLayout = await page.evaluate((id) => window.moliu.layouts.list(id), delivery.article.id)
  if (oldLayout[0]?.html !== delivery.layout.html) throw new Error('Old article output changed after template activation')

  await page.getByRole('button', { name: '文章排版', exact: true }).first().click()
  await page.getByRole('button', { name: '排版模板', exact: true }).click()
  await page.getByRole('option', { name: /^实操教程/ }).click()
  await page.getByRole('button', { name: '生成排版稿', exact: true }).click()
  await page.waitForFunction(async id => (await window.moliu.layouts.list(id)).some(item => item.html.includes('教程模板专属署名')), delivery.article.id)
  // 合集为条件字段。无论收起或展开，都不应抢占当前主题或生成按钮的格子。
  const verifyComposer = async () => {
    const aligned = await page.locator('.layout-composer').evaluate(el => {
      const theme = el.querySelector('[aria-label="排版模板"]').getBoundingClientRect()
      const collections = el.querySelector('details').getBoundingClientRect()
      const action = el.closest('.layout-controls').querySelector('.layout-generate button.primary').getBoundingClientRect()
      const scroll = el.closest('.layout-setup').getBoundingClientRect()
      return theme.bottom <= collections.top && scroll.bottom <= action.top && action.bottom <= window.innerHeight
    })
    if (!aligned) throw new Error('排版模板、公众号合集或生成按钮发生重叠')
  }
  await verifyComposer()
  await page.getByText('公众号合集', { exact: true }).click()
  await verifyComposer()
  await page.getByLabel('合集名称', { exact: true }).fill('教程合集')
  await page.getByRole('button', { name: '合集模板', exact: true }).click()
  await page.getByRole('option', { name: '实操教程', exact: true }).click()
  await page.getByRole('button', { name: '新建合集并加入', exact: true }).click()
  await page.waitForFunction(async id => Boolean((await window.moliu.layouts.listCollections(id)).selectedId), delivery.article.id)
  await page.reload()
  const collectionPreview = page.frameLocator('iframe[title="公众号实时预览"]')
  await collectionPreview.getByText('教程模板专属署名', { exact: true }).waitFor()
  const stillActive = await page.evaluate((id) => window.moliu.layouts.getAccountDefault(id, 'wechat'), account.id)
  if (stillActive?.versionNumber !== 4 || stillActive.styleConfig.brandFooterText !== '保留本窗口编辑') throw new Error('Selecting a named template changed the active account version')
  await openDesigner()
  await frame.getByText('保留本窗口编辑', { exact: true }).waitFor()
  await page.getByText('预览仅供参考；实际微信效果仍需实机验收。', { exact: true }).waitFor()
  while (await page.getByRole('button', { name: '关闭通知', exact: true }).count()) await page.getByRole('button', { name: '关闭通知', exact: true }).first().click()
  await mkdir(resolve('artifacts'), { recursive: true })
  await capture(page, { path: resolve('artifacts/account-layout-designer.png') })
  await page.setViewportSize({ width: 787, height: 850 })
  await templateSection('标题').click()
  await page.getByRole('button',{name:'二级标题样式',exact:true}).click()
  const menuBounds=await page.locator('.select-popover').evaluate(el=>{const r=el.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:innerWidth,height:innerHeight}})
  if(menuBounds.left<0 || menuBounds.top<0 || menuBounds.right>menuBounds.width || menuBounds.bottom>menuBounds.height) throw new Error(`窄窗口版式菜单超出边界：${JSON.stringify(menuBounds)}`)
  await capture(page,{path:resolve('artifacts/layout-audit/heading-menu-narrow.png')})
  await page.keyboard.press('Escape')
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  if (overflow > 1) throw new Error(`Account layout editor overflows by ${overflow}px`)
  await capture(page, { path: resolve('artifacts/account-layout-designer-narrow.png') })
}

// 使用真实账号、草稿、文章和排版 IPC 准备历史数据，模板选择和导出走用户可见入口。
async function verifyPublicTemplates(page, account) {
  const { draft, article, old, named } = await page.evaluate(async accountId => {
    const { layouts, articles } = window.moliu
    const active = await layouts.setAccountDefault({
      accountId, platform: 'wechat', themeId: 'ai-explainer', expectedVersionId: null,
      styleConfig: { brandFooterText: '实验室通讯' }
    })
    const draft = await layouts.saveAccountDraft({
      accountId, platform: 'wechat', themeId: 'forest', baseVersionId: active.id,
      expectedRevision: 0, styleConfig: { brandHeaderText: '仅设计师可见的草稿' }
    })
    const named = await layouts.saveAccountTemplate({
      accountId, name: '实操教程', themeId: 'modern', customCss: '.mly-body p { color: #124521; }',
      styleConfig: { accentColor: '#712548', bodyFontSize: 18, brandFooterText: '教程专属署名' }
    })
    await layouts.saveAccountTemplate({
      accountId, name: '合集限定', themeId: 'forest', styleConfig: { brandFooterText: '合集独立结语' }
    })
    const article = await articles.save({
      accountId, materialIds: [], manualOutline: '', status: 'draft', source: 'manual',
      rawMarkdown: '# AI 的记忆放在哪儿？\n\n::: lead 先分清保存和取用。\n:::\n\n## 为什么 AI 忘了上次的事？\n\n你上周告诉它“周三不开会”，它今天却把周三排满了。资料还在，为什么没派上用场？\n\n::: key 记忆不等同于上下文。\n:::\n\n把**记忆**想成文件柜，把**上下文**想成桌面。柜子里有这条偏好，不代表它这次就摆在桌上。\n\n::: tip 排日程之前，先让助手列出它准备遵守的时间约束。\n:::'
    })
    const old = await layouts.create({ articleId: article.id, platform: 'wechat' })
    return { draft, article, old, named }
  }, account.id)
  assert.equal(old.themeId, 'ai-explainer')
  assert.match(old.html, /#294963/i)
  const button = name => page.getByRole('button', { name, exact: true })
  const select = async (label, name) => {
    await button(label).click()
    await page.getByRole('option', { name }).click()
  }
  await page.reload()
  await button('账号定位').first().click()
  await button('查看 统一版式测试号').click()
  await page.getByRole('tab', { name: '公众号版式' }).click()
  await button('默认公众号模板').waitFor()
  assert.equal(await button('默认公众号模板').count(), 1)
  assert.equal(await page.locator('.account-layout-panel, [aria-label="模板编辑分类"]').count(), 0)
  assert.doesNotMatch(await page.locator('.account-detail').innerText(), /仅设计师可见的草稿|导出当前参数|复制模板|版式设计|标准组件样稿/)
  await select('默认公众号模板', /^实操教程/)
  await page.getByRole('tab', { name: '定位字段' }).click()
  await page.getByRole('dialog', { name: '离开版式编辑？' }).getByRole('button', { name: '取消' }).click()
  assert.equal(await button('默认公众号模板').innerText(), '实操教程')
  assert.equal(await page.evaluate(async id => (await window.moliu.layouts.getAccountDefault(id, 'wechat')).themeId, account.id), 'ai-explainer')
  await button('设为默认模板').click()
  await page.waitForFunction(async id => (await window.moliu.layouts.getAccountDefault(id, 'wechat'))?.versionNumber === 2, account.id)
  const currentDefault = () => page.evaluate(id => window.moliu.layouts.getAccountDefault(id, 'wechat'), account.id)
  const active = await currentDefault()
  assert.equal(active.customCss, named.customCss)
  assert.deepEqual(active.styleConfig, named.styleConfig)
  await button('文章排版').first().click()
  const live = page.frameLocator('iframe[title="公众号实时预览"]')
  await live.getByText('教程专属署名', { exact: true }).waitFor()
  assert.equal(await button('排版模板').count(), 1)
  assert.equal(await button('排版模板').innerText(), '实操教程')
  assert.doesNotMatch(await page.locator('.layout-controls').textContent(), /组件样稿|版式设计|排版主题|本篇模板|导入版式包|导出当前参数|高级排版设置/)
  assert.equal(await page.locator('.layout-actions').count(), 0, '实时预览不得导出旧稿')
  const save = async previousCount => {
    await button('生成排版稿').click()
    await page.waitForFunction(async ({ id, count }) => (await window.moliu.layouts.list(id)).length === count + 1,
      { id: article.id, count: previousCount })
    await button('导出长图').waitFor()
    return page.evaluate(async id => (await window.moliu.layouts.list(id))[0], article.id)
  }
  const inherited = await save(1)
  assert.equal(inherited.layoutVersionId, active.id)
  assert.match(inherited.html, /#124521/i)
  await select('排版模板', /^柠檬实验室/)
  await live.getByText('教程专属署名', { exact: true }).waitFor()
  assert.equal(await page.locator('.layout-actions').count(), 0)
  const keyBlock = live.getByText('记忆不等同于上下文。', { exact: true })
  assert.ok(await keyBlock.evaluate(el => {
    for (let block = el; block; block = block.parentElement) {
      const style = getComputedStyle(block)
      if (style.backgroundColor === 'rgb(255, 245, 206)' && parseFloat(style.borderRadius) >= 15) return true
    }
    return false
  }), '重点在实时预览中应是鹅黄圆角卡片')
  while (await button('关闭通知').count()) await button('关闭通知').first().click()
  await capture(page, { path: resolve('artifacts/account-lemon-preview.png') })
  const lemon = await save(2)
  assert.equal(lemon.themeId, 'lemon-lab')
  assert.ok(!lemon.layoutVersionId)
  assert.ok(!lemon.layoutConfigSnapshot.customCss)
  assert.equal(lemon.layoutConfigSnapshot.styleConfig.bodyFontSize, undefined)
  assert.equal(lemon.layoutConfigSnapshot.styleConfig.accentColor, undefined)
  assert.match(lemon.html, /#FFF5CE/i)
  assert.match(lemon.html, /#E6F1F2/i)
  assert.match(lemon.html, /#43524E/i)
  assert.match(lemon.html, /#E8EFDA/i)
  assert.match(lemon.html, /教程专属署名/)
  assert.doesNotMatch(lemon.html, /#124521|#712548|仅设计师可见的草稿/i)
  // 只替代系统文件夹选择器，HTML 写入仍走主进程的真实导出流程。
  const dir = join(root, 'exports')
  await mkdir(dir, { recursive: true })
  await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }) }, dir)
  await page.locator('.layout-more-actions > summary').click()
  await button('导出 HTML 文件').click()
  await page.getByText(/已导出单文件 HTML/).waitFor()
  const files = await readdir(dir)
  assert.equal(files.length, 1)
  assert.ok(files[0].includes(lemon.id.slice(0, 8)))
  assert.ok((await readFile(join(dir, files[0]), 'utf8')).includes(lemon.html))
  await select('排版模板', /^AI 科普/)
  const blue = await save(3)
  assert.equal(blue.themeId, 'ai-explainer')
  assert.match(blue.html, /#294963/i)
  assert.doesNotMatch(blue.html, /#124521|#712548|#FFF5CE|#E6F1F2|#E8EFDA/i)
  await select('排版模板', /^实操教程/)
  const explicit = await save(4)
  assert.equal(explicit.layoutConfigSnapshot.customCss, named.customCss)
  assert.match(explicit.html, /#124521/i)
  await page.getByText('公众号合集', { exact: true }).click()
  await page.getByLabel('合集名称', { exact: true }).fill('教程合集')
  await select('合集模板', /^合集限定/)
  await button('新建合集并加入').click()
  await page.waitForFunction(async id => Boolean((await window.moliu.layouts.listCollections(id)).selectedId), article.id)
  await page.reload()
  await live.getByText('合集独立结语', { exact: true }).waitFor()
  assert.equal(await button('排版模板').innerText(), '合集限定')
  const restored = await page.evaluate(async ({ id, articleId }) => ({
    drafts: await window.moliu.layouts.getAccountDraft(id, 'wechat'),
    layouts: await window.moliu.layouts.list(articleId)
  }), { id: account.id, articleId: article.id })
  assert.deepEqual(restored.drafts, draft)
  assert.equal(restored.layouts.find(item => item.id === old.id)?.html, old.html)
  assert.equal(restored.layouts.find(item => item.id === lemon.id)?.html, lemon.html)
  assert.equal((await currentDefault()).id, active.id)
  await capture(page, { path: resolve('artifacts/account-template-picker.png') })
}

let page
try {
  page = await app.firstWindow()
  page.setDefaultTimeout(12_000)
  // 本冒烟不依赖首启引导：预先标记完成，避免 reload 后引导遮罩挡住导航
  await page.evaluate(() => localStorage.setItem('moliu:first-creation-guide:v1', 'done'))
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.waitForLoadState('domcontentloaded')
  const account = await page.evaluate(() => window.moliu.accounts.save({ fields: [{ id: crypto.randomUUID(), name: '账号名称', value: '统一版式测试号', isDefault: true }], wizardAnswers: [], status: 'locked', source: 'manual' }))
  await page.reload()
  if (internal) await verifyInternalDesigner(page, account)
  else await verifyPublicTemplates(page, account)
  // 同屏切换账号时，取消和继续切换都必须保留本地草稿，不得悄悄生成正式版本。
  await page.evaluate(() => window.moliu.accounts.save({ fields: [{ id: crypto.randomUUID(), name: '账号名称', value: '未保存切换测试号', isDefault: true }], wizardAnswers: [], status: 'draft', source: 'manual' }))
  await page.reload()
  await page.getByRole('button', { name: '账号定位', exact: true }).first().click()
  await page.getByRole('button', { name: '查看 未保存切换测试号' }).click()
  const accountName = page.getByLabel('账号名称内容')
  await accountName.fill('尚未保存的名称')
  await page.getByRole('button', { name: '查看 统一版式测试号' }).click()
  const unsaved = page.getByRole('dialog', { name: '有未保存的修改' })
  await mkdir(resolve('artifacts/ui-layout-optimized'), {recursive:true})
  await unsaved.screenshot({path:resolve('artifacts/ui-layout-optimized/account-unsaved-dialog.png'), animations:'disabled'})
  await unsaved.getByRole('button', { name: '取消', exact: true }).click()
  if (await accountName.inputValue() !== '尚未保存的名称') throw new Error('取消切换丢失了未保存的账号定位')
  await page.getByRole('button', { name: '保存版本', exact: true }).click()
  await page.getByText('新版本已保存', { exact: true }).waitFor()
  const savedProfile = await page.evaluate(async () => {
    const summary = (await window.moliu.accounts.list()).find(item => item.name === '尚未保存的名称')
    return summary && window.moliu.accounts.get(summary.id)
  })
  if (!savedProfile || savedProfile.versionCount < 2 || !savedProfile.fields.some(field => field.name === '账号名称' && field.value === '尚未保存的名称')) throw new Error('账号定位字段或新版本没有保存')
  await accountName.fill('再次未保存的名称')
  await page.getByRole('button', { name: '查看 统一版式测试号' }).click()
  await unsaved.getByRole('button', { name: '继续切换', exact: true }).click()
  await page.locator('.account-detail').getByRole('heading', { name: '统一版式测试号' }).waitFor()
  await page.getByRole('button', { name: '查看 尚未保存的名称' }).click()
  await page.getByText('本地暂存 · 未保存版本', { exact: true }).waitFor()
  if (await accountName.inputValue() !== '再次未保存的名称') throw new Error('切换后没有恢复本地定位草稿')
  const persisted = await page.evaluate(id => window.moliu.accounts.get(id), savedProfile.id)
  if (persisted.currentVersionId !== savedProfile.currentVersionId || persisted.name !== savedProfile.name) throw new Error('切换账号时意外保存了定位草稿')
  await page.getByRole('button', { name: '放弃修改', exact: true }).click()
  await page.getByRole('dialog', { name: '放弃定位修改？' }).getByRole('button', { name: '放弃修改', exact: true }).click()
  if (await accountName.inputValue() !== savedProfile.name) throw new Error('主动放弃未恢复到已保存版本')
  if (errors.length) throw new Error(`Renderer errors: ${errors.join('; ')}`)
  console.log(internal
    ? 'Internal account layout smoke passed: designer, draft recovery, inline preview, JSON roundtrip, account binding and conflict handling'
    : 'Public account layout smoke passed: template-only controls, saved template, old and new theme isolation, draft integrity, HTML export, history and account changes')
} catch (error) {
  if (page) await capture(page, { path: resolve('artifacts/account-layout-failure.png') }, 1).catch(() => {})
  throw error
} finally {
  await app.close()
  if (!root.startsWith(`${resolve(tmpdir())}${sep}moliu-account-layout-smoke-`)) throw new Error('Unexpected temporary path')
  await rm(root, { recursive: true, force: true })
}

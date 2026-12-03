import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { electron } from './lib/electron-test.mjs'
import { capture } from './lib/evidence.mjs'

const root = await mkdtemp(join(tmpdir(), 'moliu-account-layout-smoke-'))
const executablePath = process.env.MOLIU_EXECUTABLE ? resolve(process.env.MOLIU_EXECUTABLE) : resolve('node_modules/electron/dist/electron.exe')
const app = await electron.launch({ executablePath, args: process.env.MOLIU_EXECUTABLE ? [] : ['.'], env: { ...process.env, MOLIU_USER_DATA_DIR: root } })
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
  const openDesigner = async () => {
    await page.getByRole('button', { name: '账号定位', exact: true }).first().click()
    await page.getByRole('button', { name: '查看 统一版式测试号' }).click()
    await page.getByRole('tab', { name: '公众号版式' }).click()
    await page.getByLabel('固定开篇说明').waitFor()
  }
  await openDesigner()
  if ((await page.evaluate(() => window.moliu.articles.list())).length) throw new Error('Test must start with zero articles')
  await page.getByLabel('固定开篇说明').fill('每周与你分享可靠的知识')
  await page.getByRole('button',{name:'二级标题样式',exact:true}).click()
  await mkdir(resolve('artifacts/layout-audit'), {recursive:true})
  await capture(page,{path:resolve('artifacts/layout-audit/heading-menu.png')})
  await page.getByRole('option',{name:'底部分隔线',exact:true}).click()
  await page.getByRole('button',{name:'引用样式',exact:true}).click()
  await capture(page,{path:resolve('artifacts/layout-audit/quote-menu.png')})
  await page.keyboard.press('Escape')
  await page.getByRole('button',{name:'正文字体',exact:true}).click()
  await capture(page,{path:resolve('artifacts/layout-audit/font-menu.png')})
  await page.keyboard.press('Escape')
  await page.getByRole('button',{name:'近似设备宽度',exact:true}).click()
  await capture(page,{path:resolve('artifacts/layout-audit/device-menu.png')})
  await page.getByRole('option',{name:'窄屏 320px',exact:true}).click()
  if (await page.locator('.layout-device').evaluate(el=>Math.round(el.getBoundingClientRect().width)) !== 320) throw new Error('设备宽度未更新')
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
  await page.getByRole('button', { name: '保存草稿', exact: true }).click()
  await page.getByText('版式草稿已保存，后续文章仍沿用当前启用版本').waitFor()
  if (await page.evaluate((id) => window.moliu.layouts.getAccountDefault(id, 'wechat'), account.id)) throw new Error('Saving draft activated layout')

  // 编辑器未依赖文章，保存草稿后重进仍可继续；侧栏离开前的未保存编辑在本窗口恢复。
  await page.getByRole('button', { name: '文章排版', exact: true }).first().click()
  await openDesigner()
  if (await page.getByLabel('固定开篇说明').inputValue() !== '每周与你分享可靠的知识') throw new Error('Saved draft not recovered')
  await page.getByLabel('固定文末署名').fill('独立作者 · 版权所有')
  await page.getByRole('button', { name: '文章排版', exact: true }).first().click()
  await openDesigner()
  if (await page.getByLabel('固定文末署名').inputValue() !== '独立作者 · 版权所有') throw new Error('Local working edits lost across navigation')
  await page.getByRole('button', { name: '启用为新版本', exact: true }).click()
  await page.locator('.account-layout-heading').getByText(/当前启用 V1/).waitFor()

  // 版式包经过实际保存/读取；导入仅改编辑区。
  const bundlePath = join(root, 'layout.json')
  await app.evaluate(({ dialog }, path) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: path }) }, bundlePath)
  await page.getByRole('button', { name: '导出当前参数', exact: true }).click()
  await page.getByText(`版式包已导出：${bundlePath}`, { exact: true }).waitFor()
  const bundle = JSON.parse(await readFile(bundlePath, 'utf8'))
  if (bundle.styleConfig.brandFooterText !== '独立作者 · 版权所有') throw new Error('Preset export lost brand copy')
  bundle.styleConfig.brandFooterText = '导入后的署名'
  await writeFile(bundlePath, JSON.stringify(bundle), 'utf8')
  await app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }) }, bundlePath)
  await page.getByRole('button', { name: '导入版式包', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('textarea[placeholder="例如：关注提示、版权说明或品牌落款"]')?.value === '导入后的署名')
  const activeBefore = await page.evaluate((id) => window.moliu.layouts.getAccountDefault(id, 'wechat'), account.id)
  if (activeBefore?.versionNumber !== 1) throw new Error('Import unexpectedly changed active version')
  await page.getByRole('button', { name: '启用为新版本', exact: true }).click()
  await page.locator('.account-layout-heading').getByText(/当前启用 V2/).waitFor()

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
  await page.getByLabel('固定文末署名').fill('保留本窗口编辑')
  await page.getByRole('button', { name: '启用为新版本', exact: true }).click()
  await page.getByRole('button', { name: '更新启用基准', exact: true }).waitFor()
  if (await page.getByLabel('固定文末署名').inputValue() !== '保留本窗口编辑') throw new Error('Conflict lost user editing')
  await page.getByRole('button', { name: '更新启用基准', exact: true }).click()
  await page.getByRole('button', { name: '启用为新版本', exact: true }).click()
  await page.locator('.account-layout-heading').getByText(/当前启用 V4/).waitFor()
  const oldLayout = await page.evaluate((id) => window.moliu.layouts.list(id), delivery.article.id)
  if (oldLayout[0]?.html !== delivery.layout.html) throw new Error('Old article output changed after template activation')

  await frame.getByText('保留本窗口编辑', { exact: true }).waitFor()
  await page.getByText('预览仅供参考；实际微信效果仍需实机验收。', { exact: true }).waitFor()
  while (await page.getByRole('button', { name: '关闭通知', exact: true }).count()) await page.getByRole('button', { name: '关闭通知', exact: true }).first().click()
  await mkdir(resolve('artifacts'), { recursive: true })
  await capture(page, { path: resolve('artifacts/account-layout-designer.png') })
  await page.setViewportSize({ width: 787, height: 850 })
  await page.getByRole('button',{name:'二级标题样式',exact:true}).click()
  const menuBounds=await page.locator('.select-popover').evaluate(el=>{const r=el.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:innerWidth,height:innerHeight}})
  if(menuBounds.left<0 || menuBounds.top<0 || menuBounds.right>menuBounds.width || menuBounds.bottom>menuBounds.height) throw new Error(`窄窗口版式菜单超出边界：${JSON.stringify(menuBounds)}`)
  await capture(page,{path:resolve('artifacts/layout-audit/heading-menu-narrow.png')})
  await page.keyboard.press('Escape')
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  if (overflow > 1) throw new Error(`Account layout editor overflows by ${overflow}px`)
  await capture(page, { path: resolve('artifacts/account-layout-designer-narrow.png') })
  // 同屏切换账号前，必须让用户决定是否丢弃定位字段的未保存修改。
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
  await page.getByRole('dialog', { name: '有未保存的修改' }).getByRole('button', { name: '放弃修改' }).click()
  await page.locator('.account-detail').getByRole('heading', { name: '统一版式测试号' }).waitFor()
  if (errors.length) throw new Error(`Renderer errors: ${errors.join('; ')}`)
  console.log('Account layout smoke passed: no-article configuration, draft recovery, inline preview, JSON roundtrip, account binding and conflict handling')
} catch (error) {
  if (page) await capture(page, { path: resolve('artifacts/account-layout-failure.png') }, 1).catch(() => {})
  throw error
} finally {
  await app.close()
  if (!root.startsWith(`${resolve(tmpdir())}${sep}moliu-account-layout-smoke-`)) throw new Error('Unexpected temporary path')
  await rm(root, { recursive: true, force: true })
}

import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { electron } from './lib/electron-test.mjs'
import { capture } from './lib/evidence.mjs'

const artifactDir = resolve('artifacts')
const root = await mkdtemp(join(tmpdir(), 'moliu-layout-smoke-'))
const executablePath = process.env.MOLIU_EXECUTABLE ? resolve(process.env.MOLIU_EXECUTABLE) : resolve('node_modules/electron/dist/electron.exe')
await mkdir(artifactDir, { recursive: true })
const app = await electron.launch({
  executablePath,
  args: process.env.MOLIU_EXECUTABLE ? [] : ['.'],
  env: { ...process.env, MOLIU_USER_DATA_DIR: root }
})
try {
  const page = await app.firstWindow()
  console.log('Layout smoke: window opened')
// 本冒烟不依赖首启引导：预先标记完成，避免 reload 后引导遮罩挡住导航
  await page.evaluate(() => localStorage.setItem('moliu:first-creation-guide:v1', 'done'))
  page.on('pageerror', (error) => console.error(`renderer:error: ${error.message}`))
  await page.waitForLoadState('domcontentloaded')
  console.log('Layout smoke: preparing isolated articles and layouts')
  const data = await page.evaluate(async () => {
    const article = await window.moliu.articles.save({
      materialIds: [], manualOutline: '', status: 'locked',
      rawMarkdown: '# 排版测试\n\n## 小标题\n\n一段正文。\n\n- 要点一', source: 'manual'
    })
    const layout = await window.moliu.layouts.create({ articleId: article.id, platform: 'wechat' })
    const rows = await window.moliu.layouts.list(article.id)
    const other = await window.moliu.articles.save({
      materialIds: [], manualOutline: '', status: 'draft', rawMarkdown: '# 另一篇文章\n\n第二篇的正文。', source: 'manual'
    })
    await window.moliu.layouts.create({ articleId: other.id, platform: 'wechat' })
    return {
      title: layout.title,
      html: layout.html,
      plain: layout.plainText,
      version: layout.articleVersionId === article.currentVersionId,
      status: layout.articleStatusSnapshot,
      saved: rows.length,
      richClipboard: await window.moliu.clipboard.writeRichText('<p><strong>带格式</strong></p>', '带格式')
    }
  })
  if (data.title !== '排版测试' || !data.html.includes('<h2') || !data.plain.includes('一段正文')
    || !data.version || data.status !== 'locked' || data.saved !== 1) throw new Error('Layout workflow failed')
  if (data.richClipboard !== true) throw new Error('Rich text clipboard bridge did not work')
  console.log('Layout smoke: generated layouts and checked clipboard')

  // F03：切换文章后，排版预览必须跟着换成那篇文章自己的稿子，不能继续显示上一篇
  await page.getByRole('button', { name: '文章排版' }).first().click()
  await page.getByText('排版测试').first().waitFor()
  await page.getByLabel('文章', { exact: true }).click()
  await page.getByRole('option', { name: '排版测试' }).click()
  await page.getByRole('button', { name: '查看已保存排版稿' }).click()
  await page.locator('.layout-preview-info > summary').click()
  await page.getByText('来自《排版测试》').waitFor()
  await page.getByLabel('文章', { exact: true }).click()
  await page.getByRole('option', { name: '另一篇文章' }).click()
  await page.getByRole('button', { name: '查看已保存排版稿' }).click()
  if (!(await page.getByText('来自《另一篇文章》').isVisible())) await page.locator('.layout-preview-info > summary').click()
  await page.getByText('来自《另一篇文章》').waitFor()
  console.log('Layout smoke: verified switching between articles')
  if (await page.getByText('来自《排版测试》').count()) throw new Error('排版预览串到了另一篇文章')
  await capture(page, { path: resolve(artifactDir, 'layout-selection-scoped.png'), animations: 'disabled' })

  // F19：不仅检查整页溢出。1001/1024px 时曾有稿件信息被工具栏挤成 0px；
  // 预览外框也曾标 375px 而正文仅 325px，导致换行与长图不一致。
  const originalViewport = page.viewportSize() ?? await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
  const info = page.locator('.layout-preview-info > summary')
  await info.click() // 收起上一步已展开的信息，逐档验证折叠状态的点击入口。
  await page.frameLocator('iframe[title="公众号排版预览"]').getByText('第二篇的正文。').waitFor()
  for (const width of [1280, 1024, 1001, 944, 787]) {
    await page.setViewportSize({ width, height: 800 })
    const metrics = await page.locator('.layout-workbench').evaluate(board => {
      const frame = board.querySelector('.layout-preview-frame')
      const pane = board.querySelector('.layout-preview-pane').getBoundingClientRect()
      const controls = [...board.querySelectorAll('.layout-preview-info > summary, .layout-actions > *')]
      return {
        pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        panelOverflow: board.scrollWidth - board.clientWidth,
        controlsFit: controls.every(control => {
          const rect = control.getBoundingClientRect()
          return rect.width > 0 && rect.left >= pane.left - 1 && rect.right <= pane.right + 1
        }),
        contentWidth: frame.contentDocument.body.clientWidth
      }
    })
    if (metrics.pageOverflow > 1 || metrics.panelOverflow > 1 || !metrics.controlsFit || metrics.contentWidth !== 375) {
      throw new Error(`${width}px 宽度下排版预览异常：${JSON.stringify(metrics)}`)
    }
    await info.click()
    await page.getByText('来自《另一篇文章》').waitFor()
    await info.click()
  }
  await capture(page, { path: resolve(artifactDir, 'layout-narrow-width.png'), animations: 'disabled' })

  // 787px 单列模式：设置面板要按内容撑开，底部入口不能被排版预览盖住。
  const advanced = page.locator('summary').filter({ hasText: '高级排版设置' })
  const fixedStyle = page.locator('summary').filter({ hasText: '固定版式设计' })
  await advanced.click()
  await fixedStyle.click()
  await page.getByRole('button', { name: '导出当前参数', exact: true }).click({ trial: true })
  if (await page.locator('.layout-setup').evaluate(el => el.scrollWidth > el.clientWidth + 1)) throw new Error('固定版式设置出现横向滚动')
  await fixedStyle.click()
  await advanced.click()
  await page.getByRole('button', { name: '预览完整组件样稿' }).click()
  await page.getByRole('button', { name: '兼容样稿', exact: true }).click()
  await page.getByRole('option', { name: '兼容样稿 · 图表长文' }).click()
  await page.frameLocator('iframe[title="固定版式组件样稿预览"]').locator('table').first().waitFor()
  await page.waitForFunction(() => {
    const doc = document.querySelector('iframe[title="固定版式组件样稿预览"]')?.contentDocument
    return doc?.body?.clientWidth === 375 && doc.documentElement.scrollHeight <= doc.documentElement.clientHeight + 1
  })
  await page.getByRole('button', { name: '返回文章预览' }).click()
  await page.setViewportSize(originalViewport)

  // F12：一键复制带格式正文，供直接粘贴进公众号编辑器
  await page.locator('.layout-more-actions > summary').click()
  await page.getByRole('button', { name: '复制图文（带格式）' }).click()
  await page.getByText('已复制图文，已准备 0 张本地图片，请粘贴后核对').waitFor()

  // 验收任务 7：两篇同名文章要能分辨，切过去后预览不能还是另一篇
  await page.waitForTimeout(1_200)
  await page.evaluate(async () => {
    const twin = await window.moliu.articles.save({
      materialIds: [], manualOutline: '', status: 'draft', rawMarkdown: '# 排版测试\n\n同名稿子的乙段正文。', source: 'manual'
    })
    await window.moliu.layouts.create({ articleId: twin.id, platform: 'wechat' })
  })
  await page.reload()
  await page.waitForLoadState('domcontentloaded')
  await page.getByRole('button', { name: '文章排版' }).first().click()
  await page.getByLabel('文章', { exact: true }).click()
  const twins = page.getByRole('option').filter({ hasText: '排版测试' })
  if (await twins.count() !== 2) throw new Error(`同名文章应出现两个选项，实际 ${await twins.count()} 个`)
  const labels = (await twins.allInnerTexts()).map((text) => text.replace(/\s+/g, ' ').trim())
  if (new Set(labels).size !== 2) throw new Error(`同名文章的两个选项无法区分：${JSON.stringify(labels)}`)
  await twins.filter({ hasText: '草稿' }).click()
  await page.getByRole('button', { name: '查看已保存排版稿' }).click()
  const articleFrame = page.frameLocator('iframe[title="公众号排版预览"]')
  await articleFrame.getByText('同名稿子的乙段正文').waitFor()
  if ((await articleFrame.locator('body').innerText()).includes('一段正文')) throw new Error('同名文章切换后预览仍是另一篇')
  await capture(page, { path: resolve(artifactDir, 'layout-same-title-distinguished.png'), animations: 'disabled' })
  console.log('Layout smoke passed: markdown rendering, version snapshot, per-article selection, rich text copy, same-title articles told apart')
} finally {
  await app.close()
  const requiredPrefix = `${resolve(tmpdir())}${sep}moliu-layout-smoke-`
  if (!root.startsWith(requiredPrefix)) throw new Error('Refusing to clean an unexpected smoke-test directory')
  await rm(root, { recursive: true, force: true })
}

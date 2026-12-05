import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { electron } from './lib/electron-test.mjs'
import { capture } from './lib/evidence.mjs'

const root = await mkdtemp(join(tmpdir(), 'moliu-layout-theme-smoke-'))
const app = await electron.launch({ executablePath: resolve('node_modules/electron/dist/electron.exe'), args: ['.'], env: { ...process.env, MOLIU_USER_DATA_DIR: root } })
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(30_000)
  page.on('pageerror', (error) => console.error('renderer:error:', error.message))
  await page.waitForLoadState('domcontentloaded')
  await page.locator('.first-creation-modal').waitFor({ state: 'visible', timeout: 5_000 }).catch(() => {})
  const guide = page.getByRole('button', { name: /稍后再说|先随便看看/ }).first()
  if (await guide.isVisible().catch(() => false)) await guide.click()
  const article = await page.evaluate(async () => window.moliu.articles.save({
    materialIds: [], manualOutline: '', status: 'locked', source: 'manual',
    rawMarkdown: '# 新版排版验收\n\n这是一段用于验证**编辑部主题**的正文。\n\n## 章节标题\n\n- 要点一\n- 要点二\n\n> 引用内容。'
  }))
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: '文章排版', exact: true }).click()
  await page.locator('.theme-gallery').waitFor()
  const editorial = page.getByRole('button', { name: /^编辑部/ })
  if (!(await editorial.getAttribute('aria-pressed'))?.includes('true')) throw new Error('默认主题不是编辑部')
  await page.getByRole('button', { name: /^现代极简/ }).click()
  await page.getByRole('button', { name: '生成排版稿' }).first().click()
  await page.getByText('微信公众号排版稿已生成').waitFor({ timeout: 60_000 })
  const layout = await page.evaluate(async (articleId) => (await window.moliu.layouts.list(articleId))[0], article.id)
  if (layout.themeId !== 'modern') throw new Error(`排版稿主题未应用现代极简：${layout.themeId}`)
  if (!layout.html.includes('#2563eb')) throw new Error('排版稿缺少现代极简主题强调色')
  await page.locator('.layout-version-item', { hasText: '现代极简' }).click()
  await page.locator('.layout-compatibility > summary').click()
  await page.getByRole('button', { name: '检查这份排版稿' }).click()
  const compatibility = page.locator('.layout-compatibility')
  await compatibility.getByText(/格式检查发现/).waitFor()
  await compatibility.getByText(/375px 渲染发现/).waitFor()
  await compatibility.getByText('复制图文', { exact: true }).waitFor()
  await compatibility.getByText('推送草稿箱', { exact: true }).waitFor()
  await page.locator('.layout-compatibility > summary').click()
  await capture(page, { path: resolve('artifacts/journey-2026-11-26/layout-theme-gallery.png'), animations: 'disabled' })

  await page.getByRole('button', { name: /^AI 科普/ }).click()
  await page.getByRole('button', { name: '预览完整组件样稿' }).click()
  const sample = page.frameLocator('iframe[title="固定版式组件样稿预览"]')
  await sample.getByText('先用一句话说明读者能解决什么问题，再展开背景。').waitFor()
  await sample.getByText('对比不同方案时，先说明判断依据，再给出建议。').waitFor()
  await sample.getByText('读者可以从一个低风险的小任务开始，把效果和人工做法对比。').waitFor()
  await capture(page, { path: resolve('artifacts/journey-2026-11-26/layout-ai-explainer.png'), animations: 'disabled' })
  for (const [label, heading] of [
    ['短科普', '先区分两件事'],
    ['实操教程', '01 读取原始记录'],
    ['图表长文', '先看整体数据']
  ]) {
    await page.getByRole('button', { name: '兼容样稿', exact: true }).click()
    await page.getByRole('option', { name: `兼容样稿 · ${label}` }).click()
    await sample.getByText(heading, { exact: true }).waitFor()
  }
  await sample.locator('table').waitFor()
  const unresolvedSampleImage = await sample.locator('img[src*="sample.invalid"]').count()
  if (unresolvedSampleImage) throw new Error('兼容样稿包含未替换的图片地址')
  await page.getByRole('button', { name: '返回文章预览' }).click()
  await page.locator('summary', { hasText: /^逐段标注/ }).click()
  await page.getByRole('button', { name: '选择正文段落', exact: true }).click()
  await page.getByRole('option', { name: /这是一段用于验证/ }).click()
  await page.getByRole('button', { name: '排版组件', exact: true }).click()
  await page.getByRole('option', { name: '重点', exact: true }).click()
  await page.getByRole('button', { name: '添加标注', exact: true }).click()
  await page.getByRole('button', { name: '移除第 1 段标注', exact: true }).click()
  await page.getByRole('button', { name: '撤销上次标注修改', exact: true }).click()
  await page.frameLocator('iframe[title="公众号实时预览"]').getByText('重点', { exact: true }).waitFor()
  await page.getByRole('button', { name: '生成排版稿' }).first().click()
  await page.waitForFunction(async (articleId) => (await window.moliu.layouts.list(articleId)).some(item => item.themeId === 'ai-explainer'), article.id)
  const explainer = await page.evaluate(async (articleId) => (await window.moliu.layouts.list(articleId)).find(item => item.themeId === 'ai-explainer'), article.id)
  if (!explainer?.html.includes('#294963') || !explainer.html.includes('章节标题') || /<style\b/i.test(explainer.html)) throw new Error('AI 科普排版稿未保留内容和内联主题样式')
  if (explainer.layoutConfigSnapshot?.plan?.annotations?.items[0]?.kind !== 'key' || !explainer.html.includes('>重点<')) throw new Error('逐段标注未保存到排版稿或生成组件')
  const current = await page.evaluate(articleId => window.moliu.articles.get(articleId), article.id)
  if (current.rawMarkdown !== article.rawMarkdown || current.currentVersionId !== article.currentVersionId) throw new Error('排版标注改变了文章原稿')
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('.layout-version-item', { hasText: 'AI 科普' }).click()
  await page.locator('summary', { hasText: /^逐段标注/ }).click()
  await page.getByRole('button', { name: '载入所选排版稿标注', exact: true }).click()
  await page.getByRole('button', { name: '移除第 1 段标注', exact: true }).waitFor()
  console.log('Layout theme smoke passed: gallery, compatibility samples, paragraph annotation undo and saved WeChat output')
} finally {
  await app.close().catch(() => {})
  if (!root.startsWith(join(tmpdir(), 'moliu-layout-theme-smoke-'))) throw new Error('Refusing to clean unexpected directory')
  await rm(root, { recursive: true, force: true })
}

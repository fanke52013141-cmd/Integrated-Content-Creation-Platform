// 用户视角全路由 UI 巡检：遍历 14 个页面、收集控制台错误、验证关键交互与 hash 路由
import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { electron } from './lib/electron-test.mjs'

const artifactDir = resolve('artifacts', 'ui-audit')
await mkdir(artifactDir, { recursive: true })
const userDataDir = resolve(tmpdir(), `moliu-ui-audit-${Date.now()}`)
const executablePath = resolve('node_modules/electron/dist/electron.exe')

const application = await electron.launch({
  executablePath,
  args: ['.'],
  env: { ...process.env, MOLIU_USER_DATA_DIR: userDataDir }
})

const issues = []
const routeResults = []
let window

function record(severity, route, message) {
  issues.push({ severity, route, message })
}

function check(condition, severity, route, message) {
  if (!condition) record(severity, route, message)
  return condition
}

try {
  window = await application.firstWindow()
// 本冒烟不依赖首启引导：预先标记完成，避免 reload 后引导遮罩挡住导航
  await window.evaluate(() => localStorage.setItem('moliu:first-creation-guide:v1', 'done'))
  const consoleErrors = []
  window.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  window.on('pageerror', (error) => record('P0', 'global', `pageerror: ${error.message}`))

  window.setDefaultTimeout(10000)
  await window.reload({ waitUntil: 'domcontentloaded' })
  await window.getByRole('heading', { name: '创作台', level: 1 }).waitFor()
  await window.keyboard.press('Tab')
  check(await window.locator('.skip-link').evaluate(el => document.activeElement === el), 'P2', 'global', '首个 Tab 焦点未落在 skip-link 上')
  await window.locator('.skip-link').press('Enter')
  check(await window.locator('main').evaluate(el => document.activeElement === el), 'P1', 'global', '未聚焦主内容')

  // --- P1 hash 路由: 刷新保留路由 ---
  await window.getByRole('button', { name: '账号定位' }).first().click()
  await window.waitForTimeout(300)
  const hashAfterNav = await window.evaluate(() => window.location.hash)
  check(hashAfterNav.includes('accounts'), 'P1', 'routing', `点击导航后 hash 未更新: ${hashAfterNav}`)
  await window.reload()
  await window.getByRole('heading', { level: 1, name: '账号定位' }).waitFor()
  const hashAfterReload = await window.evaluate(() => window.location.hash)
  const titleAfterReload = await window.locator('main h1').innerText()
  check(hashAfterReload.includes('accounts'), 'P0', 'routing', `刷新后 hash 丢失: ${hashAfterReload}`)
  check(titleAfterReload.includes('账号定位'), 'P0', 'routing', `刷新后未恢复到账号页, 标题: ${titleAfterReload}`)

  // --- 遍历全部 14 个路由 ---
  const routes = [
    { id: 'home', expect: '创作台' },
    { id: 'data', expect: '数据与备份' },
    { id: 'prompts', expect: '提示词' },
    { id: 'accounts', expect: '账号定位' },
    { id: 'providers', expect: '模型配置' },
    { id: 'hotspots', expect: '热点洞察' },
    { id: 'topics', expect: '选题生成' },
    { id: 'frameworks', expect: '内容框架' },
    { id: 'articles', expect: '文章创作' },
    { id: 'visuals', expect: '智能配图' },
    { id: 'reviews', expect: '内容评审' },
    { id: 'layouts', expect: '文章排版' },
    { id: 'publishing', expect: '发布管理' },
    { id: 'materials', expect: '素材库' }
  ]

  for (const route of routes) {
    consoleErrors.length = 0
    try {
      await window.evaluate((id) => { window.location.hash = `#/${id}` }, route.id)
      await window.getByRole('heading', { level: 1, name: route.expect, exact: true }).waitFor()
      const pageTitle = await window.locator('main h1').innerText()
      const ok = pageTitle.includes(route.expect)
      if (!ok) record('P1', route.id, `页面标题"${pageTitle}"与预期"${route.expect}"不符`)
      const pageContent = await window.locator('.content').innerText()
      check(pageContent.trim().length > 5, 'P1', route.id, '页面内容为空')
      if (consoleErrors.length > 0) {
        record('P1', route.id, `控制台错误: ${consoleErrors.slice(0, 3).join(' | ')}`)
      }
      routeResults.push({ route: route.id, ok, title: pageTitle, errors: consoleErrors.length })
      await window.screenshot({ path: resolve(artifactDir, `route-${route.id}.png`) })
    } catch (error) {
      record('P0', route.id, `路由加载异常: ${error.message}`)
      routeResults.push({ route: route.id, ok: false, title: 'ERROR', errors: -1 })
    }
  }

  // --- 关键交互: 供应商页添加模型, 校验表单空提交 ---
  await window.evaluate(() => { window.location.hash = '#/providers' })
  await window.waitForTimeout(400)
  await window.getByRole('button', { name: 'DeepSeek' }).first().click()
  await window.waitForTimeout(300)
  const saveButton = window.locator('.provider-editor').getByRole('button', { name: '加密保存' })
  await saveButton.click()
  await window.waitForTimeout(300)
  const nameFieldError = await window.locator('.provider-editor .field-error').count()
  check(nameFieldError >= 1, 'P1', 'providers', `provider 表单空提交后内联错误数量 ${nameFieldError}（应为 ≥1，提示 API Key 必填）`)

  // --- 关键交互: 素材页手动添加空提交, 验证 P2-5 表单内联错误 + 首错误聚焦 ---
  await window.evaluate(() => { window.location.hash = '#/materials' })
  await window.waitForTimeout(400)
  await window.getByRole('button', { name: /我的素材/ }).click()
  await window.getByRole('button', { name: '导入文字 / 研究报告' }).first().click()
  await window.waitForTimeout(300)
  const dialogVisible = await window.locator('.manual-material-dialog').count()
  check(dialogVisible === 1, 'P1', 'materials', '手动素材对话框未打开')
  await window.locator('.manual-material-dialog').getByRole('button', { name: '加入素材库' }).click()
  await window.waitForTimeout(300)
  const inlineErrors = await window.locator('.manual-material-dialog .field-error').allInnerTexts()
  check(inlineErrors.length >= 2, 'P1', 'materials', `空提交后内联错误数量 ${inlineErrors.length} < 2: ${JSON.stringify(inlineErrors)}`)
  const focusedTag = await window.evaluate(() => document.activeElement?.getAttribute('name') ?? document.activeElement?.tagName)
  check(focusedTag === 'title', 'P2', 'materials', `空提交后首错误聚焦位置: ${focusedTag}（预期 title）`)
  // Escape 关闭对话框 (P0-5 focus trap)
  await window.keyboard.press('Escape')
  await window.waitForTimeout(300)
  const dialogAfterEsc = await window.locator('.manual-material-dialog').count()
  check(dialogAfterEsc === 0, 'P1', 'materials', 'Escape 未能关闭手动素材对话框')

  const emptyState = await window.getByRole('heading', { name: '暂无素材', exact: true }).count()
  check(emptyState === 1, 'P2', 'materials', '素材库空状态未显示')

  // --- 截图总览 ---
  await window.evaluate(() => { window.location.hash = '#/home' })
  await window.waitForTimeout(500)
  await window.screenshot({ path: resolve(artifactDir, 'final-dashboard.png') })
} finally {
  if (window) await window.screenshot({ path: resolve(artifactDir, 'final-state.png') }).catch(() => {})
  await application.close()
}

// --- 输出报告 ---
const p0 = issues.filter((i) => i.severity === 'P0')
const p1 = issues.filter((i) => i.severity === 'P1')
const p2 = issues.filter((i) => i.severity === 'P2')
const report = {
  timestamp: new Date().toISOString(),
  summary: { totalIssues: issues.length, p0: p0.length, p1: p1.length, p2: p2.length },
  routes: routeResults,
  issues
}
await writeFile(resolve(artifactDir, 'ui-audit-report.json'), JSON.stringify(report, null, 2))

console.log('=== UI 巡检完成 ===')
console.log(`路由遍历: ${routeResults.filter((r) => r.ok).length}/${routeResults.length} 正常`)
for (const r of routeResults) console.log(`  ${r.ok ? '✓' : '✗'} ${r.route} -> ${r.title} (console errors: ${r.errors})`)
console.log(`\n问题统计: P0=${p0.length} P1=${p1.length} P2=${p2.length}`)
for (const issue of p0) console.log(`  [P0] [${issue.route}] ${issue.message}`)
for (const issue of p1) console.log(`  [P1] [${issue.route}] ${issue.message}`)
for (const issue of p2) console.log(`  [P2] [${issue.route}] ${issue.message}`)

if (issues.length) process.exitCode = 1

import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { electron } from './lib/electron-test.mjs'

const directory = await mkdtemp(join(tmpdir(), 'moliu-pending-import-'))
const cases = [
  { stage: 'review', page: '内容评审', field: '评审意见 JSON', material: JSON.stringify({ problems: [{ issue: '核对出处', position: '第一段' }] }), title: '独立评审' },
  { stage: 'visual-plan', page: '智能配图', field: '配图方案 JSON', material: JSON.stringify({ cover: { prompt: '手绘书桌' } }), title: '独立配图' },
  { stage: 'publish-form', page: '发布管理', field: '发布字段 JSON', material: JSON.stringify({ publishTitle: '对外发布标题', digest: '发布摘要' }), title: '独立交付' }
]
process.env.MOLIU_SMOKE_BACKGROUND = '1'

async function launch() {
  return electron.launch({
    executablePath: resolve('node_modules/electron/dist/electron.exe'),
    args: ['.'],
    env: { ...process.env, MOLIU_USER_DATA_DIR: directory }
  })
}

async function open(page, item, resume) {
  await page.locator('.sidebar').getByRole('button', { name: item.page, exact: true }).click()
  await page.getByRole('button', { name: resume ? '继续办理暂存材料' : '补件或暂存材料', exact: true }).click()
  return page.getByRole('dialog', { name: '本页补件' })
}

let app = await launch()
try {
  let page = await app.firstWindow()
  page.setDefaultTimeout(10000)
  for (const item of cases) {
    const dialog = await open(page, item, false)
    await dialog.getByRole('button', { name: '关闭本页补件', exact: true }).waitFor()
    await dialog.getByRole('button', { name: '文章', exact: true }).click()
    const searchBox = page.getByRole('textbox', { name: '文章：筛选选项' })
    const searchStyle = await searchBox.evaluate(el => {
      const { borderColor, borderRadius } = getComputedStyle(el)
      return { borderColor, borderRadius }
    })
    await page.keyboard.press('Escape')
    const layout = await dialog.evaluate((el, search) => {
      const footer = el.querySelector('footer')
      const buttons = [...footer.querySelectorAll('button')].map(button => button.getBoundingClientRect())
      const name = getComputedStyle(el.querySelector('label.field input'))
      return {
        aligned: getComputedStyle(footer).justifyContent === 'flex-end' && buttons.length === 3 &&
          buttons.every((rect, index) => !index || rect.left - buttons[index - 1].right >= 8),
        consistent: ['borderColor', 'borderRadius']
          .every(key => search[key] === name[key]) && search.borderRadius === '8px'
      }
    }, searchStyle)
    assert.ok(layout.aligned && layout.consistent, item.stage + ': 补件搜索框和底部操作栏样式')
    const field = dialog.getByRole('textbox', { name: item.field, exact: true })
    await field.click()
    await page.keyboard.insertText(item.material)
    assert.equal(await field.inputValue(), item.material, item.stage)
    await dialog.getByRole('button', { name: '暂存材料', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    assert.equal((await page.evaluate(stage => window.moliu.imports.getPending(stage), item.stage)).material, item.material)
  }
  const extraReviews = ['并行评审甲', '并行评审乙']
  for (const name of extraReviews) {
    const dialog = await open(page, cases[0], false)
    await dialog.getByRole('textbox', { name: '待办名称' }).fill(name)
    await dialog.getByRole('textbox', { name: '评审意见 JSON' }).fill(JSON.stringify({ problems: [{ issue: name, position: '第一段' }] }))
    await dialog.getByRole('button', { name: '暂存材料' }).click()
    await dialog.waitFor({ state: 'hidden' })
  }
  const beforeRestart = await page.evaluate(async () => (await window.moliu.articles.listSummaries({ limit: 1 })).total)
  assert.equal(beforeRestart, 0)
  await app.close()

  app = await launch()
  page = await app.firstWindow()
  page.setDefaultTimeout(10000)
  await page.locator('.sidebar').getByRole('button', { name: '内容评审', exact: true }).click()
  const chooser = page.getByRole('combobox', { name: '选择待办' })
  await chooser.waitFor()
  assert.equal(await chooser.locator('option').count(), 3)
  for (const name of extraReviews) {
    await chooser.selectOption({ label: name })
    const dialog = await open(page, cases[0], true)
    assert.match(await dialog.getByRole('textbox', { name: '评审意见 JSON' }).inputValue(), new RegExp(name))
    await dialog.getByRole('textbox', { name: '正文 Markdown' }).fill(`# ${name}\n\n独立正文。`)
    await dialog.getByRole('button', { name: '应用评审意见' }).click()
    await dialog.waitFor({ state: 'hidden' })
  }
  const results = []
  for (const item of cases) {
    const dialog = await open(page, item, true)
    assert.equal(await dialog.getByRole('textbox', { name: item.field, exact: true }).inputValue(), item.material)
    if (item.stage === 'review' || item.stage === 'visual-plan') {
      await dialog.getByRole('textbox', { name: '正文 Markdown' }).fill(`# ${item.title}\n\n本页补入正文。`)
    }
    if (item.stage === 'publish-form') {
      assert.equal(await dialog.getByText(/成品排版 HTML|选择排版文件/).count(), 0)
      const layout = await page.evaluate(async () => {
        const article = await window.moliu.articles.save({ status: 'draft', source: 'manual', materialIds: [], manualOutline: '', rawMarkdown: '# 独立交付\n\n交付正文。' })
        return window.moliu.layouts.create({ articleId: article.id, platform: 'wechat' })
      })
      await dialog.getByRole('button', { name: '文章', exact: true }).click()
      await page.getByRole('textbox', { name: '文章：筛选选项' }).fill('独立交付')
      await page.getByRole('option', { name: /独立交付/ }).click()
      await dialog.getByLabel('已有排版稿').selectOption(layout.id)
      await dialog.getByRole('button', { name: '暂存材料' }).click()
      await dialog.waitFor({ state: 'hidden' })
      await open(page, item, true)
      await dialog.locator('select option:checked[value="' + layout.id + '"]').waitFor({ state: 'attached' })
    }
    const applyLabel = { review: '应用评审意见', 'visual-plan': '应用配图方案', 'publish-form': '应用发布字段' }[item.stage]
    await dialog.getByRole('button', { name: applyLabel, exact: true }).click()
    await page.getByText('材料已办理，可在当前环节继续使用。').waitFor({ timeout: 10000 })
    const result = await page.evaluate(async ({ title, stage }) => {
      const article = (await window.moliu.articles.listSummaries({ search: title, limit: 10 })).items.find(item => item.title === title)
      if (!article) return null
      const layouts = await window.moliu.layouts.list(article.id)
      const form = stage === 'publish-form' ? await window.moliu.publishing.getForm(article.id) : null
      const records = stage === 'review' ? await window.moliu.reviews.listTasks(article.id)
        : stage === 'visual-plan' ? await window.moliu.visuals.list(article.id) : layouts
      return {
        matches: records.length, versionMatches: records[0]?.articleVersionId === article.currentVersionId,
        pending: await window.moliu.imports.getPending(stage),
        publishTitle: form?.publishTitle,
        formLayoutMatches: form?.layoutId === layouts[0]?.id
      }
    }, item)
    assert.ok(result, item.stage)
    assert.equal(result.matches, 1, item.stage)
    assert.equal(result.versionMatches, true, item.stage)
    assert.equal(result.pending, null, item.stage)
    if (item.stage === 'publish-form') {
      assert.equal(result.publishTitle, '对外发布标题')
      assert.equal(result.formLayoutMatches, true)
    }
    results.push(item.stage)
  }
  const afterResume = await page.evaluate(async () => (await window.moliu.articles.listSummaries({ limit: 10 })).total)
  assert.equal(afterResume, cases.length + extraReviews.length)
  await page.getByRole('button', { name: '导入交付信息', exact: true }).click()
  const importDialog = page.getByRole('dialog', { name: '导入交付信息', exact: true })
  await importDialog.getByRole('textbox', { name: '粘贴 JSON' }).fill(JSON.stringify({ publishTitle: '旧文件标题', digest: '确认采用的摘要' }))
  await importDialog.getByRole('button', { name: '解析预览' }).click()
  await importDialog.getByRole('button', { name: '导入 1 条' }).click()
  await page.getByRole('dialog', { name: '替换发布标题？' }).getByRole('button', { name: '取消', exact: true }).click()
  await page.getByRole('dialog', { name: '替换摘要？' }).getByRole('button', { name: '采用导入值', exact: true }).click()
  await importDialog.waitFor({ state: 'hidden' })
  const form = await page.evaluate(async () => {
    const { items } = await window.moliu.articles.listSummaries({ search: '独立交付', limit: 10 })
    return window.moliu.publishing.getForm(items[0].id)
  })
  assert.equal(form.publishTitle, '对外发布标题')
  assert.equal(form.digest, '确认采用的摘要')

  const reflow = await page.evaluate(async () => {
    const api = window.moliu
    const original = await api.articles.save({ status: 'locked', source: 'manual', materialIds: [], manualOutline: '', rawMarkdown: '# 历史版式样稿\n\n旧正文。' })
    const oldLayout = await api.layouts.create({ articleId: original.id, platform: 'wechat', themeId: 'wechat-green', styleConfig: { accentColor: '#123456' } })
    const updated = await api.articles.save({ ...original, rawMarkdown: '# 更新后的历史版式样稿\n\n新正文。', source: 'manual' })
    return { id: updated.id, oldLayoutId: oldLayout.id, versionId: updated.currentVersionId }
  })
  await page.locator('.sidebar').getByRole('button', { name: '文章排版', exact: true }).click()
  const layoutPicker = page.locator('.layouts-page .article-picker')
  await layoutPicker.getByRole('button', { name: '文章', exact: true }).click()
  await page.getByRole('textbox', { name: '文章：筛选选项' }).fill('更新后的历史版式样稿')
  await page.getByRole('option', { name: /更新后的历史版式样稿/ }).click()
  await page.getByRole('button', { name: '沿用此版式重新排版' }).click()
  await page.getByText(/历史版式样稿 → 更新后的历史版式样稿/).waitFor()
  const layouts = await page.evaluate(id => window.moliu.layouts.list(id), reflow.id)
  assert.equal(layouts.length, 2)
  const oldLayout = layouts.find(layout => layout.id === reflow.oldLayoutId)
  const newLayout = layouts.find(layout => layout.articleVersionId === reflow.versionId)
  assert.match(oldLayout.plainText, /旧正文/)
  assert.match(newLayout.plainText, /新正文/)
  assert.equal(newLayout.layoutConfigSnapshot.themeId, oldLayout.layoutConfigSnapshot.themeId)
  assert.equal(newLayout.layoutConfigSnapshot.styleConfig.accentColor, '#123456')

  const isOutsideRecent = await page.evaluate(async id => {
    const api = window.moliu
    for (let i = 0; i < 101; i++) await api.articles.save({ status: 'draft', source: 'manual', materialIds: [], manualOutline: '', rawMarkdown: `# 较新稿件 ${i}\n\n正文` })
    return !(await api.articles.listSummaries({ limit: 100 })).items.some(article => article.id === id)
  }, reflow.id)
  assert.equal(isOutsideRecent, true)
  await page.locator('.sidebar').getByRole('button', { name: '发布管理', exact: true }).click()
  await page.getByRole('button', { name: '小红书', exact: true }).click()
  const source = page.getByRole('region', { name: '使用文章生成或选图' })
  await source.getByRole('button', { name: '文章', exact: true }).click()
  await page.getByRole('textbox', { name: '文章：筛选选项' }).fill('更新后的历史版式样稿')
  await page.getByRole('option', { name: /更新后的历史版式样稿/ }).click()
  await source.getByRole('button', { name: '使用文章配图' }).waitFor()
  await page.waitForFunction(() => [...document.querySelectorAll('button')].some(button => button.textContent === '使用文章配图' && !button.disabled))
  const target = join(directory, 'desktop-diagnostic-report.json')
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath })
  }, target)
  await page.locator('.sidebar').getByRole('button', { name: '数据与备份', exact: true }).click()
  await page.getByRole('button', { name: '查看诊断', exact: true }).click()
  const diagnostics = page.getByRole('dialog', { name: '本地诊断', exact: true })
  await diagnostics.getByRole('button', { name: '导出诊断报告', exact: true }).click()
  await diagnostics.getByText('诊断报告已导出').waitFor()
  const reportText = await readFile(target, 'utf8')
  const report = JSON.parse(reportText)
  assert.equal(report.events.filter(event => event.phase === 'pending-complete' && event.outcome === 'completed').length, cases.length + extraReviews.length)
  assert.equal(new Set(report.events.map(event => event.session)).size, 2)
  for (const text of ['并行评审甲', '原人工标题', '对外发布标题', '交付正文', directory]) assert.ok(!reportText.includes(text), text)
  console.log(JSON.stringify({ saved: cases.length + extraReviews.length, restoredAndCompleted: results.length + extraReviews.length, diagnosticEvents: report.events.length,
    diagnosticSessions: new Set(report.events.map(event => event.session)).size, diagnosticCompletions: cases.length + extraReviews.length, sensitiveMarkersExported: 0 }))
} finally {
  await app.close()
}

import { createServer } from 'node:http'
import { mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { electron } from './lib/electron-test.mjs'
import { capture } from './lib/evidence.mjs'

const REVIEW_XML = '<评审意见>位置：开头｜严重程度：中｜问题：钩子偏弱｜建议：用反问强化冲突\n总体建议：强化开头。</评审意见>'
const REVISED_MARKDOWN = '# 改稿标题\n\n这是改稿后的正文。'

const server = createServer(async (request, response) => {
  if (request.method !== 'POST' || request.url !== '/v1/chat/completions') return response.writeHead(404).end()
  let body = ''
  for await (const chunk of request) body += chunk
  const content = body.includes('审稿并使用') ? REVIEW_XML : REVISED_MARKDOWN
  response.setHeader('Content-Type', 'application/json')
  response.end(JSON.stringify({ model: 'review-smoke', choices: [{ message: { content }, finish_reason: 'stop' }] }))
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const address = server.address()
const smokeRoot = resolve(tmpdir(), 'moliu-review-smoke')
const root = resolve(smokeRoot, String(Date.now()))
const executablePath = process.env.MOLIU_EXECUTABLE ? resolve(process.env.MOLIU_EXECUTABLE) : resolve('node_modules/electron/dist/electron.exe')
await mkdir(root, { recursive: true })
const app = await electron.launch({
  executablePath,
  args: process.env.MOLIU_EXECUTABLE ? [] : ['.'],
  env: { ...process.env, MOLIU_USER_DATA_DIR: root }
})
try {
  const page = await app.firstWindow()
  page.on('pageerror', (error) => console.error(`renderer:error: ${error.message}`))
  await page.waitForLoadState('domcontentloaded')
  // 首启引导弹窗会拦截后续所有点击：全新 userData 环境必弹，等它挂载后关掉；没有则跳过
  await page.getByRole('button', { name: '稍后再说' }).first().click({ timeout: 8000 }).catch(() => {})
  await page.getByRole('button', { name: '模型配置' }).first().click()
  await page.getByRole('button', { name: '新增配置' }).click()
  await page.getByLabel('显示名称').fill('Review')
  await page.getByLabel('接口地址').fill(`http://127.0.0.1:${address.port}/v1`)
  await page.locator('.provider-editor').getByLabel(/访问密钥/).fill('x')
  await page.getByLabel('显示别名').fill('Review')
  await page.getByLabel('模型标识').fill('review-smoke')
  await page.locator('.provider-editor').getByRole('button', { name: '测试并加密保存' }).click()
  await page.getByText('供应商配置已加密保存').waitFor()
  const data = await page.evaluate(async () => {
    const provider = (await window.moliu.providers.list())[0]
    const model = 'review-smoke'
    const article = await window.moliu.articles.save({
      materialIds: [], manualOutline: 'x', status: 'draft', rawMarkdown: '# 原稿\n\n正文', source: 'manual'
    })
    const role = await window.moliu.reviews.saveRole({
      name: '审稿人', systemPrompt: '审稿并使用 <评审意见> 输出',
      extractionTag: '评审意见', extractionOccurrence: 'last', dimensions: ['可读性'], sortOrder: 0
    })
    const offline = await window.moliu.providers.save({
      displayName: '断链供应商', protocol: 'openai-compatible', baseUrl: 'http://127.0.0.1:9/v1',
      defaultModel: 'unreachable-model', enabled: true, isRelay: false,
      capabilities: { chat: true, jsonMode: false, streaming: false, vision: false, image: false },
      models: [{ modelId: 'unreachable-model', displayName: 'Unreachable', reasoningVariants: [], isDefault: true, enabled: true }],
      apiKey: 'x'
    })
    const brokenRole = await window.moliu.reviews.saveRole({
      name: '接了断链供应商的审稿人', systemPrompt: '审稿并使用 <评审意见> 输出',
      providerId: offline.id, model: 'unreachable-model',
      extractionTag: '评审意见', extractionOccurrence: 'last', dimensions: ['可读性'], sortOrder: 1
    })
    const saveVersion = (markdown) => window.moliu.articles.save({
      id: article.id, materialIds: [], manualOutline: 'x', status: 'draft', rawMarkdown: markdown, source: 'manual'
    })

    // 1. 正常评审并应用
    const started = await window.moliu.reviews.start({
      articleId: article.id, roleIds: [role.id], fallbackProviderId: provider.id, fallbackModel: model
    })
    for (const opinion of started.task.opinions) for (const problem of opinion.problems) await window.moliu.reviews.updateProblem({ ...problem, adopted: true })
    const candidate = await window.moliu.reviews.apply(started.task.id, provider.id, model)
    const originalBeforeAdopt = await window.moliu.articles.get(article.id)
    if (originalBeforeAdopt.currentVersionId !== article.currentVersionId) throw new Error('Generating a review candidate changed the original')
    const applied = await window.moliu.articles.adoptCandidate({ articleId: article.id, candidateId: candidate.id, expectedVersionId: originalBeforeAdopt.currentVersionId, expectedCandidateVersionId: candidate.currentVersionId })
    const appliedTask = (await window.moliu.reviews.listTasks(article.id)).find((task) => task.id === started.task.id)

    // 2. 评审基线绑定版本：文章改版后旧意见不得强制应用
    const second = await window.moliu.reviews.start({
      articleId: article.id, roleIds: [role.id], fallbackProviderId: provider.id, fallbackModel: model
    })
    const beforeStale = second.task.articleVersionNumber
    for (const opinion of second.task.opinions) for (const problem of opinion.problems) await window.moliu.reviews.updateProblem({ ...problem, adopted: true })
    await saveVersion('# 手工改成的新版本\n\n已经是另一版正文了。')
    let staleRejected = ''
    try {
      await window.moliu.reviews.apply(second.task.id, provider.id, model)
    } catch (error) {
      staleRejected = error instanceof Error ? error.message : String(error)
    }
    const staleMutation = await window.moliu.reviews.setProblemsAdopted(second.task.id, false)
      .then(() => '', error => String(error))
    if (!staleMutation.includes('历史意见只读')) throw new Error('旧版评审不能再改动采纳状态')
    const forcedRejected = await window.moliu.reviews.apply(second.task.id, provider.id, model, true).then(() => '', e => String(e))

    // 3. 部分角色失败记 partial，全部失败记 failed；failed 的任务不能被应用
    const partial = await window.moliu.reviews.start({
      articleId: article.id, roleIds: [role.id, brokenRole.id], fallbackProviderId: provider.id, fallbackModel: model
    })
    const allFailed = await window.moliu.reviews.start({
      articleId: article.id, roleIds: [brokenRole.id], fallbackProviderId: provider.id, fallbackModel: model
    })
    let failedApplyRejected = ''
    try {
      await window.moliu.reviews.apply(allFailed.task.id, provider.id, model)
    } catch (error) {
      failedApplyRejected = error instanceof Error ? error.message : String(error)
    }
    return {
      articleId: article.id,
      partialTaskId: partial.task.id,
      failedTaskId: allFailed.task.id,
      opinions: started.task.opinions.filter((opinion) => opinion.roleId).length,
      checkerPresent: started.task.opinions.some((opinion) => opinion.roleName === '机器体检'),
      problems: started.task.opinions.find((opinion) => opinion.roleId)?.problems.length ?? 0,
      appliedStatus: appliedTask?.status,
      appliedMarkdown: applied.rawMarkdown,
      boundVersionNumber: started.task.articleVersionNumber,
      baselineVersionId: started.task.articleVersionId,
      staleRejected,
      staleVersionNumber: beforeStale,
      forcedRejected,
      partialStatus: partial.task.status,
      partialOpinions: partial.task.opinions.filter((opinion) => opinion.roleId).length,
      partialFailedCount: partial.failed.length,
      allFailedStatus: allFailed.task.status,
      allFailedCount: allFailed.failed.length,
      allFailedRoleName: allFailed.failed[0]?.roleName,
      failedApplyRejected
    }
  })
  if (data.opinions !== 1 || data.problems !== 1) throw new Error('Review opinion not parsed')
  if (!data.checkerPresent) throw new Error('Deterministic machine-check opinion missing')
  if (data.appliedStatus !== 'applied') throw new Error(`Applied task status is ${data.appliedStatus}`)
  if (!data.appliedMarkdown.includes('改稿标题')) throw new Error('Applied review did not rewrite the article')
  if (!data.baselineVersionId || data.boundVersionNumber !== 1) throw new Error(`Review task is not bound to the reviewed version: ${JSON.stringify(data)}`)
  if (!/第\s*\d+\s*版/.test(data.staleRejected)) throw new Error(`Stale review apply was not rejected: ${data.staleRejected}`)
  if (!data.forcedRejected.includes('请重新评审')) throw new Error('Legacy force flag bypassed version checks')
  if (data.allFailedStatus !== 'failed') throw new Error(`All-failed review reported status ${data.allFailedStatus}`)
  if (data.allFailedCount !== 1 || !data.allFailedRoleName) throw new Error('Failed roles are not reported per role')
  if (data.partialStatus !== 'partial') throw new Error(`Partial review run reported status ${data.partialStatus}`)
  if (data.partialOpinions !== 1 || data.partialFailedCount !== 1) throw new Error('Partial review run lost the successful opinion or the failure')
  if (!data.failedApplyRejected) throw new Error('A fully failed review task was still applied')
  await page.getByRole('button', { name: '内容评审' }).first().click()
  await page.evaluate((id) => { location.hash = `/reviews?articleId=${encodeURIComponent(id)}` }, data.articleId)
  const failedTask = page.locator(`[data-review-task-id="${data.failedTaskId}"]`)
  if (!(await failedTask.getByRole('button', { name: /按所选 \d+ 条改稿/ }).isDisabled())) throw new Error('评审全部失败时不应允许生成备选稿')
  await page.getByRole('button', { name: '评审角色', exact: true }).click()
  const roleDialog = page.getByRole('dialog', { name: '新建评审角色' })
  await roleDialog.getByLabel('名称').fill('规则验收角色')
  await roleDialog.getByRole('button', { name: '评审角色模型' }).click()
  await page.getByRole('option').filter({ hasText: 'Review' }).first().click()
  await roleDialog.locator('.role-extraction-rule > summary').click()
  await roleDialog.getByLabel('标签名').fill('校验结果')
  await roleDialog.getByRole('button', { name: '取第几块' }).click()
  await page.getByRole('option', { name: '第一个', exact: true }).click()
  await capture(page, { path: resolve('artifacts', 'review-role-rule.png'), animations: 'disabled' })
  await roleDialog.getByRole('button', { name: '保存', exact: true }).click()
  await roleDialog.waitFor({ state: 'hidden' })
  const roleData = await page.evaluate(async () => ({ role: (await window.moliu.reviews.listRoles()).find(role => role.name === '规则验收角色'), provider: (await window.moliu.providers.list()).find(provider => provider.displayName === 'Review') }))
  if (roleData.role?.extractionTag !== '校验结果' || roleData.role.extractionOccurrence !== 'first' || roleData.role.providerId !== roleData.provider?.id || roleData.role.model !== 'review-smoke') throw new Error('评审角色解析规则或模型绑定没有保存')
  const pendingTask = page.locator(`[data-review-task-id="${data.partialTaskId}"]`)
  await pendingTask.getByRole('button', { name: '全部选择', exact: true }).click()
  await pendingTask.locator('input[name="problemAdopted"]:not(:checked)').first().waitFor({ state: 'detached' })
  await pendingTask.locator('.review-task-more > summary').click()
  await pendingTask.getByRole('button', { name: '全部忽略', exact: true }).click()
  await pendingTask.locator('input[name="problemAdopted"]:checked').first().waitFor({ state: 'detached' })
  await page.setViewportSize({ width: 1280, height: 1024 })
  await capture(page, { path: resolve('artifacts', 'review-history.png'), animations: 'disabled' })
  if (!(await pendingTask.locator('.review-task-more').evaluate(el => el.open))) await pendingTask.locator('.review-task-more > summary').click()
  await pendingTask.getByRole('button', { name: '手动加问题', exact: true }).click()
  const problemDialog = page.getByRole('dialog', { name: '手动添加评审问题' })
  await problemDialog.getByRole('button', { name: '添加问题', exact: true }).click()
  await problemDialog.getByRole('alert').getByText('请填写问题').waitFor()
  await problemDialog.getByLabel('问题', { exact: true }).fill('测试手动评审问题')
  await problemDialog.getByRole('button', { name: '严重度' }).click()
  await page.getByRole('option', { name: '高', exact: true }).click()
  await problemDialog.getByRole('button', { name: '添加问题', exact: true }).click()
  await problemDialog.waitFor({ state: 'hidden' })
  const manualProblem = await page.evaluate(async ({ articleId, taskId }) => (await window.moliu.reviews.listTasks(articleId)).find(task => task.id === taskId)?.opinions.flatMap(opinion => opinion.problems).find(problem => problem.issue === '测试手动评审问题'), { articleId: data.articleId, taskId: data.partialTaskId })
  if (manualProblem?.severity !== 'high' || manualProblem.suggestion !== '请人工判断如何修改') throw new Error('手动问题严重度或默认建议没有保存')
  for (const [label, severity] of [['中', 'medium'], ['低', 'low']]) {
    if (!(await pendingTask.locator('.review-task-more').evaluate(el => el.open))) await pendingTask.locator('.review-task-more > summary').click()
    await pendingTask.getByRole('button', { name: '手动加问题', exact: true }).click()
    await problemDialog.getByLabel('问题', { exact: true }).fill(`测试${label}严重度问题`)
    await problemDialog.getByRole('button', { name: '严重度' }).click()
    await page.getByRole('option', { name: label, exact: true }).click()
    await problemDialog.getByRole('button', { name: '添加问题', exact: true }).click()
    await problemDialog.waitFor({ state: 'hidden' })
    const saved = await page.evaluate(async ({ articleId, taskId, issue }) => (await window.moliu.reviews.listTasks(articleId)).find(task => task.id === taskId)?.opinions.flatMap(opinion => opinion.problems).find(problem => problem.issue === issue), { articleId: data.articleId, taskId: data.partialTaskId, issue: `测试${label}严重度问题` })
    if (saved?.severity !== severity) throw new Error(`${label}严重度没有保存`)
  }
  const severityColors = await pendingTask.evaluate(task =>
    ['高', '中', '低'].map(level => {
      const badge = [...task.querySelectorAll('.review-problem-meta > .badge')].find(node => node.textContent.includes(level + '严重度'))
      if (!badge) throw new Error(level + '严重度标签未展示')
      return getComputedStyle(badge).backgroundColor
    }))
  if (new Set(severityColors).size !== 3) throw new Error('三档评审严重度不能使用相同的底色')
  const reviewSizes = await page.evaluate(() => ['.review-composer > h2', '.review-output > header h2']
    .map(selector => getComputedStyle(document.querySelector(selector)).fontSize))
  if (reviewSizes.join() !== '18px,18px') throw new Error('评审左右面板标题层级不一致')
  await page.locator('.page-intro-actions > .review-more-actions > summary').click()
  await page.getByRole('button', { name: '导入评审', exact: true }).click()
  const reviewImport = page.getByRole('dialog', { name: '导入评审' })
  await reviewImport.locator('textarea[name="importContent"]').fill('{无效 JSON')
  await reviewImport.getByRole('button', { name: '解析预览' }).click()
  await reviewImport.getByRole('alert').waitFor()
  await reviewImport.locator('textarea[name="importContent"]').fill(JSON.stringify({ problems: [{ position: '第一段', severity: 'high', issue: '导入问题验收', suggestion: '补充来源' }] }))
  await reviewImport.getByRole('button', { name: '解析预览' }).click()
  await reviewImport.getByRole('region', { name: '导入预览' }).getByText(/导入问题验收/).waitFor()
  await reviewImport.getByRole('button', { name: '实际送审版本' }).click()
  await page.getByRole('option', { name: /^第 \d+ 版$/ }).last().click()
  await capture(page, { path: resolve('artifacts', 'review-import-preview.png'), animations: 'disabled' })
  await reviewImport.getByRole('button', { name: '导入 1 条' }).click()
  await reviewImport.waitFor({ state: 'hidden' })
  const importedProblem = await page.evaluate(async articleId => (await window.moliu.reviews.listTasks(articleId)).flatMap(task => task.opinions.flatMap(opinion => opinion.problems)).find(problem => problem.issue === '导入问题验收'), data.articleId)
  if (importedProblem?.severity !== 'high' || importedProblem.suggestion !== '补充来源') throw new Error('导入评审未保存到所选文章')
  console.log('Review smoke passed: version binding, stale baseline rejection, no stale overrides, partial/failed statuses, UI adopt and ignore actions')
} finally {
  await app.close()
  await new Promise((r) => server.close(r))
}
const db = new DatabaseSync(resolve(root, 'moliu.db'))
const rows = db.prepare('SELECT status, article_version_id, failures_json FROM review_tasks').all()
db.close()
if (rows.length < 4) throw new Error(`Expected at least 4 persisted review tasks, got ${rows.length}`)
if (!rows.some((row) => row.status === 'failed' && String(row.failures_json).includes('断链'))) throw new Error('Failed review task did not persist which role failed')
if (!rows.every((row) => row.article_version_id)) throw new Error('Review task without article version binding')
if (!root.startsWith(`${smokeRoot}${sep}`)) throw new Error('Unexpected cleanup target')
await rm(root, { recursive: true, force: true })

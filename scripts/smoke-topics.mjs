import { createServer } from 'node:http'
import { mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { electron } from './lib/electron-test.mjs'
import { capture } from './lib/evidence.mjs'

const topicPayload = {
  选题主题: 'AI Agent 真正落地前，先跨过这三道业务坎',
  切入角度: '从工具热闹转向具体工作流的业务价值',
  目标读者: '正在尝试把 AI 用进日常工作的职场人',
  核心观点: '决定成败的不是模型能力，而是流程重构',
  情绪基调: '理性、鼓励',
  拟标题方向: '别急着上 AI Agent：先看懂它最容易卡住的三件事',
  备注: ''
}

const server = createServer(async (request, response) => {
  if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
    response.writeHead(404).end()
    return
  }
  let body = ''
  for await (const chunk of request) body += chunk
  const parsed = JSON.parse(body)
  const isTopic = JSON.stringify(parsed.messages).includes('选题策划助手')
  response.setHeader('Content-Type', 'application/json')
  response.end(JSON.stringify({
    model: 'moliu-smoke',
    choices: [{ message: { content: JSON.stringify(isTopic ? topicPayload : { ok: true }) }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 100, completion_tokens: 100 }
  }))
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const address = server.address()
if (!address || typeof address === 'string') throw new Error('Mock model server did not start')

const executablePath = process.env.MOLIU_EXECUTABLE
  ? resolve(process.env.MOLIU_EXECUTABLE)
  : resolve('node_modules/electron/dist/electron.exe')
const applicationArgs = process.env.MOLIU_EXECUTABLE ? [] : ['.']
const artifactDir = resolve('artifacts')
const smokeRoot = resolve(tmpdir(), 'moliu-topic-smoke')
const userDataDir = resolve(smokeRoot, String(Date.now()))
await mkdir(artifactDir, { recursive: true })
await mkdir(userDataDir, { recursive: true })

const application = await electron.launch({
  executablePath,
  args: applicationArgs,
  env: { ...process.env, MOLIU_USER_DATA_DIR: userDataDir }
})

try {
  const window = await application.firstWindow()
  window.on('pageerror', (error) => console.error(`renderer:error: ${error.message}`))
  await window.waitForLoadState('domcontentloaded')
  // 首启引导弹窗会拦截后续所有点击：全新 userData 环境必弹，等它挂载后关掉；没有则跳过
  await window.getByRole('button', { name: '稍后再说' }).first().click({ timeout: 8000 }).catch(() => {})

  await window.getByRole('button', { name: '模型配置' }).first().click()
  await window.getByRole('button', { name: '新增配置' }).click()
  await window.getByLabel('显示名称').fill('本地验收模型')
  await window.getByLabel('接口地址').fill(`http://127.0.0.1:${address.port}/v1`)
  await window.locator('.provider-editor').getByLabel(/访问密钥/).fill('smoke-key')
  await window.getByLabel('显示别名').fill('Smoke Topic Model')
  await window.getByLabel('模型标识').fill('moliu-smoke')
  await window.locator('.provider-editor').getByRole('button', { name: '测试并加密保存' }).click()
  await window.getByText('供应商配置已加密保存').waitFor()

  await window.getByRole('button', { name: '账号定位' }).click()
  await window.getByRole('button', { name: '新建账号' }).first().click()
  await window.getByPlaceholder('在这里写下你的想法…').waitFor()
  await window.getByPlaceholder('在这里写下你的想法…').fill('选题验收账号')
  await window.getByRole('button', { name: '保存并继续' }).click()
  for (let index = 0; index < 6; index += 1) {
    await window.getByRole('button', { name: '跳过这一问' }).click()
  }
  await window.getByRole('button', { name: '手动填写字段' }).click()
  await window.getByRole('button', { name: '保存为草稿' }).click()
  await window.getByRole('button', { name: '保存并锁定' }).click()
  await window.waitForFunction(async () => (await window.moliu.accounts.list()).some(account => account.name === '选题验收账号' && account.status === 'locked'))

  await window.getByRole('button', { name: '选题生成' }).first().click()
  await window.locator('.topics-page h1').waitFor()
  await window.locator('textarea[name="seedKeyword"]').fill('AI Agent 工作流落地')
  // 2026-11-03 数量改为分段直选控件
  await window.getByRole('group', { name: '数量' }).getByRole('button', { name: '2 条', exact: true }).click()
  await window.getByRole('button', { name: '生成 2 条选题' }).click()
  // 提示语必须精确到 toast：页面本身就有"…生成多条选题草稿"的说明，用局部文本会一直命中它而形同没断言
  await window.getByText('已生成 2 条选题草稿').waitFor({ timeout: 30_000 })
  if (await window.locator('.topic-card').count() !== 2) throw new Error('选题生成没有产出 2 个候选')
  await window.getByText('AI Agent 真正落地前，先跨过这三道业务坎').first().waitFor()
  await window.setViewportSize({ width: 1280, height: 1024 })
  await capture(window, { path: resolve(artifactDir, 'topic-generation.png'), fullPage: false, animations: 'disabled' })

  const card = window.locator('.topic-card').first()
  const topicLayout = await card.evaluate(el => {
    const actions = [...el.querySelectorAll('.topic-card-actions button')].map(button => button.getBoundingClientRect())
    const header = el.querySelector('header').getBoundingClientRect()
    return {
      sizes: ['.topic-composer-head h3', '.topic-card-title h3'].map(selector => getComputedStyle(document.querySelector(selector)).fontSize),
      usable: actions.length === 5 && actions.every((rect, index) =>
        rect.width >= 32 && rect.height >= 32 && rect.right <= header.right + 1 &&
        (!index || rect.left - actions[index - 1].right >= 4))
    }
  })
  if (!topicLayout.usable || topicLayout.sizes.join() !== '18px,14px') throw new Error('选题卡标题层级或按钮点击区不符合规范')
  await card.getByTitle('加入选题库').click()
  await window.getByText('已加入选题库').waitFor()
  await window.getByRole('button', { name: /我的选题库/ }).click()
  const libraryCard = window.locator('.topic-card').first()
  await libraryCard.getByRole('button', { name: '锁定选题', exact: true }).click()
  await window.getByText('已锁定为创作基线').waitFor()
  await libraryCard.locator('[title="编辑"]').click()
  await window.getByText('打磨选题草稿').waitFor()
  const topicEditor = window.locator('.topic-editor-dialog')
  await topicEditor.locator('label').filter({ hasText: '选题主题' }).locator('textarea').fill('编辑后的 AI Agent 选题主题')
  await topicEditor.locator('label').filter({ hasText: '核心观点' }).locator('textarea').fill('编辑后的核心观点')
  await window.getByRole('button', { name: '保存新版本' }).click()
  await window.getByText('选题已保存为新版本').waitFor()
  const editedTopic = await window.evaluate(async () => (await window.moliu.topics.list()).find(topic => topic.fields['选题主题'] === '编辑后的 AI Agent 选题主题'))
  if (editedTopic?.fields['核心观点'] !== '编辑后的核心观点' || editedTopic.versionCount < 2) throw new Error('选题字段或新版本没有保存')

  await window.locator('.topic-page-actions > summary').click()
  await window.getByRole('button', { name: /配置选题字段/ }).click()
  const schemaDialog = window.locator('.topic-schema-dialog')
  await capture(window, { path: resolve('artifacts', 'topic-schema-default.png'), animations: 'disabled' })
  await window.getByRole('button', { name: '添加字段' }).click()
  await schemaDialog.locator('.topic-schema-row').last().locator('input').first().fill('系列栏目')
  await schemaDialog.getByRole('button', { name: '保存字段' }).click()
  await window.getByText('新字段已成为后续生成的全局默认').waitFor()
  const savedSchema = await window.evaluate(() => window.moliu.topics.getSchema())
  await window.locator('.topic-page-actions > summary').click()
  await window.getByRole('button', { name: /配置选题字段/ }).click()
  await schemaDialog.locator('.topic-schema-row').first().getByRole('button', { name: '下移' }).click()
  const reorderedNames = await schemaDialog.locator('input[name="schemaFieldName"]').evaluateAll(nodes => nodes.map(node => node.value))
  if (reorderedNames[0] !== savedSchema[1].name || reorderedNames[1] !== savedSchema[0].name) throw new Error('字段下移没有生效')
  await schemaDialog.locator('.topic-schema-row').last().getByRole('button', { name: '删除字段' }).click()
  if (await schemaDialog.locator('.topic-schema-row').count() !== savedSchema.length - 1) throw new Error('删除字段没有生效')
  await schemaDialog.getByRole('button', { name: '保存字段' }).click()
  await schemaDialog.waitFor({ state: 'hidden' })
  const changedSchema = await window.evaluate(() => window.moliu.topics.getSchema())
  if (changedSchema.length !== savedSchema.length - 1 || changedSchema[0].id !== savedSchema[1].id || changedSchema[1].id !== savedSchema[0].id) throw new Error('字段排序或删除没有持久化')
  await window.locator('.topic-page-actions > summary').click()
  await window.getByRole('button', { name: /配置选题字段/ }).click()
  await schemaDialog.getByRole('button', { name: '恢复默认' }).click()
  await window.getByRole('dialog', { name: '恢复默认选题字段？' }).getByRole('button', { name: '确认', exact: true }).click()
  await window.getByText('已恢复默认字段，请保存后生效').waitFor()
  if (await schemaDialog.locator('input[name="schemaFieldName"]').evaluateAll(nodes => nodes.some(node => node.value === '系列栏目'))) throw new Error('恢复默认后弹窗没有显示默认字段')
  await schemaDialog.getByRole('button', { name: '取消', exact: true }).click()
  const afterCancel = await window.evaluate(() => window.moliu.topics.getSchema())
  if (JSON.stringify(afterCancel) !== JSON.stringify(changedSchema)) throw new Error('恢复默认后取消不应修改已保存的字段')
  await window.locator('.topic-page-actions > summary').click()
  await window.getByRole('button', { name: /配置选题字段/ }).click()
  await schemaDialog.getByRole('button', { name: '恢复默认' }).click()
  await window.getByRole('dialog', { name: '恢复默认选题字段？' }).getByRole('button', { name: '确认', exact: true }).click()
  await schemaDialog.getByRole('button', { name: '保存字段' }).click()
  await schemaDialog.waitFor({ state: 'hidden' })
  const resetSchema = await window.evaluate(() => window.moliu.topics.getSchema())
  if (resetSchema.length !== 7 || resetSchema.some(field => field.name === '系列栏目')) throw new Error('保存后没有持久化默认字段')
  await window.evaluate(fields => window.moliu.topics.saveSchema(fields), savedSchema)
  await window.getByRole('button', { name: /选题草稿/ }).click()
  const draftId = await window.evaluate(async () => (await window.moliu.topics.list()).find(topic => topic.status === 'draft')?.id)
  if (!draftId) throw new Error('缺少用于验证生成框架的草稿')
  await window.locator('.topic-card').getByRole('button', { name: '锁定并生成框架', exact: true }).first().click()
  await window.locator('.frameworks-page h1').waitFor()
  const locked = await window.evaluate(async id => (await window.moliu.topics.list()).find(topic => topic.id === id)?.status, draftId)
  if (locked !== 'locked') throw new Error('生成框架前未锁定选题')
  await window.getByRole('button', { name: '选题生成', exact: true }).click()
  await window.locator('.topic-page-actions > summary').click()
  await window.locator('.topic-page-actions').getByRole('button', { name: '导入', exact: true }).click()
  const importDialog = window.getByRole('dialog', { name: '导入选题' })
  await importDialog.locator('textarea[name="importContent"]').fill(JSON.stringify({ topics: [{ title: '选题映射验收', fields: { '外部观点': '映射后的观点' } }] }))
  await importDialog.getByRole('button', { name: '解析预览' }).click()
  await importDialog.locator('.import-mapping > summary').click()
  await importDialog.getByRole('button', { name: '外部观点 映射到' }).click()
  await window.getByRole('option', { name: '核心观点', exact: true }).click()
  await importDialog.getByRole('button', { name: '导入 1 条' }).click()
  await importDialog.waitFor({ state: 'hidden' })
  const importedTopic = await window.evaluate(async () => (await window.moliu.topics.list()).find(topic => topic.fields['选题主题'] === '选题映射验收'))
  if (importedTopic?.fields['核心观点'] !== '映射后的观点') throw new Error('选题字段映射没有保存')
  await window.getByRole('button', { name: '手动新建', exact: true }).click()
  const manualDialog = window.getByRole('dialog', { name: '手动新建选题' })
  const manualTitle = manualDialog.getByLabel('选题主题', { exact: true })
  // 单主题会从创作区带入；先验收预填，再显式清空，确保非空检查真的被触发。
  if (await manualTitle.inputValue() !== 'AI Agent 工作流落地') throw new Error('手动选题未带入创作区主题')
  await manualTitle.fill('')
  await manualDialog.getByLabel('核心观点（可选）').fill('不能用观点代替标题')
  await manualDialog.getByRole('button', { name: '创建选题' }).click()
  await manualDialog.getByRole('alert').waitFor()
  await manualTitle.fill('手动选题验收')
  await manualDialog.getByLabel('核心观点（可选）').fill('手动填写的观点')
  await manualDialog.getByRole('button', { name: '创建选题' }).click()
  await manualDialog.waitFor({ state: 'hidden' })
  const manualTopic = await window.evaluate(async () => (await window.moliu.topics.list()).find(topic => topic.fields['选题主题'] === '手动选题验收'))
  if (manualTopic?.fields['核心观点'] !== '手动填写的观点') throw new Error('手动选题字段没有保存')
  const generationTask = await window.evaluate(async () => (await window.moliu.generation.list(40)).find(task => task.domain === 'topics' && task.status === 'succeeded'))
  if (!generationTask?.resultIds?.length) throw new Error('选题生成任务缺少结果定位信息')
  await window.getByRole('button', { name: '生成任务', exact: true }).click()
  const taskCenter = window.getByRole('dialog', { name: '生成任务' })
  await taskCenter.locator('.task-item').filter({ hasText: generationTask.label }).getByRole('button', { name: '打开结果' }).first().click()
  await taskCenter.waitFor({ state: 'hidden' })
  await window.waitForFunction(id => location.hash.includes(`topicId=${encodeURIComponent(id)}`), generationTask.resultIds[0])
  console.log('Topic smoke test passed: batch generation, versions, library, lock, schema persistence, lock before framework')
} finally {
  await application.close()
  await new Promise((resolve) => server.close(resolve))
}

const database = new DatabaseSync(resolve(userDataDir, 'moliu.db'))
const topicRow = database.prepare(`
  SELECT t.status, COUNT(v.id) AS version_count, EXISTS(SELECT 1 FROM topic_library l WHERE l.topic_id = t.id) AS in_library
  FROM topics t JOIN topic_versions v ON v.topic_id = t.id
  GROUP BY t.id ORDER BY version_count DESC LIMIT 1
`).get()
const schemaRow = database.prepare("SELECT name FROM topic_schema_fields WHERE name = '系列栏目'").get()
database.close()
if (topicRow?.status !== 'locked' || topicRow.version_count < 2 || topicRow.in_library !== 1 || !schemaRow) {
  throw new Error('Topic state, version history, library, or schema was not persisted')
}

const requiredPrefix = `${smokeRoot}${sep}`
if (!userDataDir.startsWith(requiredPrefix)) throw new Error('Refusing to clean an unexpected smoke-test directory')
await rm(userDataDir, { recursive: true, force: true })

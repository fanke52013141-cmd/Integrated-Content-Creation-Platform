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

  await window.getByRole('button', { name: 'AI 服务' }).first().click()
  await window.getByRole('button', { name: /空白配置/ }).click()
  await window.getByLabel('显示名称').fill('本地验收模型')
  await window.getByLabel('接口地址').fill(`http://127.0.0.1:${address.port}/v1`)
  await window.locator('.provider-editor').getByLabel(/访问密钥/).fill('smoke-key')
  await window.getByLabel('显示别名').fill('Smoke Topic Model')
  await window.getByLabel('模型标识').fill('moliu-smoke')
  await window.locator('.provider-editor').getByRole('button', { name: '测试并加密保存' }).click()
  await window.getByText('供应商配置已加密保存').waitFor()

  await window.getByRole('button', { name: '账号定位' }).click()
  await window.getByRole('button', { name: '新建账号' }).first().click()
  await window.getByText('建立账号基线').waitFor()
  await window.getByPlaceholder('在这里写下你的想法…').fill('选题验收账号')
  await window.getByRole('button', { name: '保存并继续' }).click()
  for (let index = 0; index < 6; index += 1) {
    await window.getByRole('button', { name: '跳过这一问' }).click()
  }
  await window.getByRole('button', { name: '手动填写字段' }).click()
  await window.getByRole('button', { name: '保存为草稿' }).click()
  await window.getByRole('button', { name: '保存并锁定' }).click()
  await window.getByRole('button', { name: '解锁编辑' }).waitFor()

  await window.getByRole('button', { name: '选题生成' }).first().click()
  await window.locator('.topics-page h1').waitFor()
  await window.getByRole('button', { name: '导入', exact: true }).first().click()
  const importDialog = window.getByRole('dialog', { name: '导入选题' })
  await importDialog.getByRole('tab', { name: '粘贴内容' }).click()
  await importDialog.locator('textarea[name="importContent"]').fill('选题主题,切入角度\n测试选题,实际场景')
  await importDialog.getByRole('button', { name: '解析预览' }).click()
  await importDialog.getByText('解析结果').waitFor()
  await importDialog.getByRole('button', { name: '内容格式' }).click()
  await window.getByRole('option', { name: 'Markdown 列表' }).click()
  await importDialog.getByText('解析结果').waitFor({ state: 'hidden' })
  if (await importDialog.getByRole('button', { name: '导入', exact: true }).isEnabled()) throw new Error('切换格式后旧预览仍可导入')
  await importDialog.getByRole('button', { name: '取消' }).click()
  await window.locator('textarea[name="seedKeyword"]').fill('AI Agent 工作流落地')
  // 2026-11-03 数量改为分段直选控件
  await window.getByRole('group', { name: '数量' }).getByRole('button', { name: '2 条', exact: true }).click()
  await window.getByRole('button', { name: '生成 2 条选题' }).click()
  // 提示语必须精确到 toast：页面本身就有"…生成多条选题草稿"的说明，用局部文本会一直命中它而形同没断言
  await window.getByText('已生成 2 条选题草稿').waitFor({ timeout: 30_000 })
  if (await window.locator('.topic-card').count() !== 2) throw new Error('选题生成没有产出 2 个候选')
  await window.getByText('AI Agent 真正落地前，先跨过这三道业务坎').first().waitFor()
  await capture(window, { path: resolve(artifactDir, 'topic-generation.png'), fullPage: false, animations: 'disabled' })

  const card = window.locator('.topic-card').first()
  await card.getByTitle('加入选题库').click()
  await window.getByText('已加入选题库').waitFor()
  await window.getByRole('button', { name: /我的选题库/ }).click()
  const libraryCard = window.locator('.topic-card').first()
  await libraryCard.getByTitle('锁定选题').click()
  await window.getByText('已锁定为创作基线').waitFor()
  await libraryCard.locator('[title="编辑"]').click()
  await window.getByText('打磨选题草稿').waitFor()
  const editorDialog = window.getByRole('dialog', { name: '打磨选题草稿' })
  if (await editorDialog.locator('.modal-scroll-body').count() !== 1) throw new Error('选题编辑字段应在独立滚动区中')
  const editorGeometry = await editorDialog.evaluate(el => {
    const body = el.querySelector('.modal-scroll-body').getBoundingClientRect()
    const footer = el.querySelector('footer').getBoundingClientRect()
    return { bodyBottom: body.bottom, footerTop: footer.top, footerBottom: footer.bottom, viewport: innerHeight }
  })
  if (editorGeometry.bodyBottom > editorGeometry.footerTop + 1 || editorGeometry.footerBottom > editorGeometry.viewport) throw new Error('选题编辑操作栏被遮挡')
  await capture(window, { path: resolve(artifactDir, 'topic-editor-current.png'), fullPage: false, animations: 'disabled' })
  await window.locator('.topic-editor-dialog textarea').first().fill('编辑后的 AI Agent 选题主题')
  await window.getByRole('button', { name: '保存新版本' }).click()
  await window.getByText('选题已保存为新版本').waitFor()

  await window.getByRole('button', { name: /配置选题字段/ }).click()
  await window.getByRole('button', { name: '添加字段' }).click()
  const schemaDialog = window.locator('.topic-schema-dialog')
  await schemaDialog.locator('.topic-schema-row').last().locator('input').first().fill('系列栏目')
  await schemaDialog.getByRole('button', { name: '保存字段' }).click()
  await window.getByText('新字段已成为后续生成的全局默认').waitFor()
  await window.getByRole('button', { name: /配置选题字段/ }).click()
  await schemaDialog.getByRole('button', { name: '恢复默认' }).click()
  await window.getByRole('dialog', { name: '恢复默认选题字段？' }).getByRole('button', { name: '确认' }).click()
  await schemaDialog.locator('.topic-schema-row').last().locator('input').first().waitFor()
  if (await schemaDialog.locator('input[value="系列栏目"]').count()) throw new Error('恢复默认未更新弹窗草稿')
  await schemaDialog.getByRole('button', { name: '取消' }).click()
  const savedSchema = await window.evaluate(() => window.moliu.topics.getSchema())
  if (!savedSchema.some(field => field.name === '系列栏目')) throw new Error('取消恢复默认不应改写已保存字段')
  console.log('Topic smoke test passed: batch generation, versions, library, lock, schema persistence')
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

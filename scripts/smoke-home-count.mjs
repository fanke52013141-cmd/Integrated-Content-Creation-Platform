import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { electron } from './lib/electron-test.mjs'
import { DatabaseSync } from 'node:sqlite'

const root = await mkdtemp(join(tmpdir(), 'moliu-home-count-'))
const app = await electron.launch({ executablePath: resolve('node_modules/electron/dist/electron.exe'), args: ['.'], env: { ...process.env, MOLIU_USER_DATA_DIR: root } })
try {
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.evaluate(async () => {
    localStorage.setItem('moliu:first-creation-guide:v1', 'done')
    let firstId = ''
    for (let i = 0; i < 35; i++) {
      const article = await window.moliu.articles.save({ materialIds: [], manualOutline: '', status: 'draft', source: 'manual', rawMarkdown: `# 草稿 ${i}\n\n正文` })
      if (i === 0) firstId = article.id
    }
    for (let i = 0; i < 4; i++) await window.moliu.articles.save({ materialIds: [], manualOutline: '', status: 'locked', source: 'manual', rawMarkdown: `# ${i === 3 ? '长标题验收' + 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.repeat(12) : `锁定 ${i}`}\n\n正文` })
    localStorage.setItem('moliu:active-work', JSON.stringify({ articleId: firstId, title: '草稿 0', status: 'draft', stage: 'articles' }))
  })
  const db = new DatabaseSync(join(root, 'moliu.db'))
  const insert = db.prepare('INSERT INTO generation_tasks (id, domain, label, status, detail, started_at, finished_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
  const base = Date.now()
  for (let i = 0; i < 25; i++) {
    const time = new Date(base + i * 1000).toISOString()
    insert.run(`home-count-task-${i}`, 'topics', `测试任务 ${i}`, i === 0 ? 'failed' : 'succeeded', i === 0 ? '测试失败' : '', time, time)
  }
  db.close()
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('.home-pending').getByText('35 篇草稿待完善').waitFor()
  await page.locator('.home-pending').getByText('1 个任务需要检查').waitFor()
  await page.locator('.home-resume').getByText('草稿 0', { exact: true }).waitFor()
  await page.locator('.home-work-board').getByText('39 篇').waitFor()
  const board = page.locator('.home-work-board')
  for (const [width, height] of [[960, 640], [1280, 1024]]) {
    await page.setViewportSize({ width, height })
    const longRow = board.locator('.home-board-list article').filter({ hasText: '长标题验收' })
    const normalRow = board.locator('.home-board-list article').filter({ hasText: '锁定 2' })
    const longButton = await longRow.getByRole('button', { name: '继续写作' }).boundingBox()
    const normalButton = await normalRow.getByRole('button', { name: '继续写作' }).boundingBox()
    if (!longButton || !normalButton || longButton.width < normalButton.width - 1) throw new Error(`${width}px 长标题挤压了继续写作按钮`)
    const title = longRow.locator('strong')
    const geometry = await title.evaluate(el => ({ height: el.clientHeight, fullHeight: el.scrollHeight, title: el.getAttribute('title'), text: el.textContent }))
    if (geometry.fullHeight <= geometry.height || geometry.title !== geometry.text) throw new Error(`${width}px 长标题未折叠或完整标题不可查`)
  }
  await board.getByRole('button', { name: '下一页' }).click()
  await board.getByText('2 / 4').waitFor()
  await board.getByRole('searchbox', { name: '搜索作品' }).fill('草稿 0')
  await board.getByText('1 篇', { exact: true }).waitFor()
  await board.getByText('草稿 0', { exact: true }).waitFor()
  if (await board.getByRole('button', { name: '下一页' }).count()) throw new Error('搜索结果未重置到第一页')
  await page.locator('.home-pending').getByRole('button', { name: '打开', exact: true }).click()
  await page.getByRole('group', { name: '文章状态' }).getByRole('button', { name: '草稿', exact: true }).waitFor()
  if (await page.getByRole('group', { name: '文章状态' }).getByRole('button', { name: '草稿', exact: true }).getAttribute('aria-pressed') !== 'true') throw new Error('待完善入口未筛选草稿')
  await page.getByRole('button', { name: '创作台', exact: true }).click()
  await page.locator('.home-resume').getByRole('button', { name: '继续写作' }).click()
  await page.waitForFunction(() => location.hash.startsWith('#/articles?articleId='))
  console.log('Home counts smoke passed: 35 drafts among 39 articles')
} finally {
  await app.close()
  if (!root.startsWith(`${resolve(tmpdir())}${sep}moliu-home-count-`)) throw new Error('Refusing to clean an unexpected smoke-test directory')
  await rm(root, { recursive: true, force: true })
}

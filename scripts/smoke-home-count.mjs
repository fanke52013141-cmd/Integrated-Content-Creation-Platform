import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { electron } from './lib/electron-test.mjs'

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
    for (let i = 0; i < 4; i++) await window.moliu.articles.save({ materialIds: [], manualOutline: '', status: 'locked', source: 'manual', rawMarkdown: `# 锁定 ${i}\n\n正文` })
    localStorage.setItem('moliu:active-work', JSON.stringify({ articleId: firstId, title: '草稿 0', status: 'draft', stage: 'articles' }))
  })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('.home-pending').getByText('35 篇草稿待完善').waitFor()
  await page.locator('.home-resume').getByText('草稿 0', { exact: true }).waitFor()
  await page.locator('.home-work-board').getByText('39 篇').waitFor()
  const board = page.locator('.home-work-board')
  await board.getByRole('button', { name: '下一页' }).click()
  await board.getByText('2 / 4').waitFor()
  await board.getByRole('searchbox', { name: '搜索作品' }).fill('草稿 0')
  await board.getByText('1 篇', { exact: true }).waitFor()
  await board.getByText('草稿 0', { exact: true }).waitFor()
  if (await board.getByRole('button', { name: '下一页' }).count()) throw new Error('搜索结果未重置到第一页')
  await page.locator('.home-resume').getByRole('button', { name: '继续写作' }).click()
  await page.waitForFunction(() => location.hash.startsWith('#/articles?articleId='))
  console.log('Home counts smoke passed: 35 drafts among 39 articles')
} finally {
  await app.close()
  if (!root.startsWith(`${resolve(tmpdir())}${sep}moliu-home-count-`)) throw new Error('Refusing to clean an unexpected smoke-test directory')
  await rm(root, { recursive: true, force: true })
}

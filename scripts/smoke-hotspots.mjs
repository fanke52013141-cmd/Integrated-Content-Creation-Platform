import { mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { electron } from './lib/electron-test.mjs'
import { capture } from './lib/evidence.mjs'

const executablePath = process.env.MOLIU_EXECUTABLE
  ? resolve(process.env.MOLIU_EXECUTABLE)
  : resolve('node_modules/electron/dist/electron.exe')
const applicationArgs = process.env.MOLIU_EXECUTABLE ? [] : ['.']
const artifactDir = resolve('artifacts')
const smokeRoot = resolve(tmpdir(), 'moliu-hotspot-smoke')
const userDataDir = resolve(smokeRoot, String(Date.now()))
await mkdir(artifactDir, { recursive: true })
await mkdir(userDataDir, { recursive: true })

const application = await electron.launch({
  executablePath,
  args: applicationArgs,
  env: {
    ...process.env,
    MOLIU_USER_DATA_DIR: userDataDir
  }
})

const observed = { visibleOnWall: 0, discovered: 0 }
try {
  const window = await application.firstWindow()
  window.on('pageerror', (error) => console.error(`renderer:error: ${error.message}`))
  await window.waitForLoadState('domcontentloaded')
  // 首启引导弹窗会拦截后续所有点击：全新 userData 环境必弹，等它挂载后关掉；没有则跳过
  await window.getByRole('button', { name: '稍后再说' }).first().click({ timeout: 8000 }).catch(() => {})
  await window.getByRole('button', { name: '热点洞察' }).click()
  await window.getByRole('heading', { name: '热点洞察' }).waitFor()

  // F19：默认只展示精选信号源，其余平台要在「平台设置」里仍可发现与打开
  const sourceCards = window.locator('.hotspot-source-rail > div > button')
  await sourceCards.first().waitFor({ timeout: 20_000 })
  const railCount = await sourceCards.count()
  if (railCount < 5) throw new Error(`默认展示的信号源过少，received ${railCount}`)

  await window.locator('.hotspot-page-actions > summary').click()
  await window.getByRole('button', { name: '平台设置' }).click()
  const sourceManager = window.locator('.source-manager-dialog')
  await sourceManager.waitFor()
  const managedSources = sourceManager.locator('.source-manager-list article')
  const sourceCount = await managedSources.count()
  if (sourceCount < 40) {
    throw new Error(`Expected at least 40 discovered sources, received ${sourceCount}`)
  }
  if (railCount >= sourceCount) {
    throw new Error(`平台设置应列出全部信号源：rail ${railCount} / manager ${sourceCount}`)
  }
  const lastCheckbox = managedSources.last().locator('input[type="checkbox"]')
  await lastCheckbox.scrollIntoViewIfNeeded()
  const lastChecked = await lastCheckbox.isChecked()
  await lastCheckbox.setChecked(!lastChecked)
  await lastCheckbox.setChecked(lastChecked)
  const footerVisible = await sourceManager.getByRole('button', { name: '保存设置' }).isVisible()
  if (!footerVisible) throw new Error('滚动平台列表后保存设置不可见')
  await managedSources.first().scrollIntoViewIfNeeded()
  await capture(window, {
    path: resolve(artifactDir, 'hotspot-platform-manager.png'),
    fullPage: false,
    animations: 'disabled',
    timeout: 90_000
  })
  const readRows = () => managedSources.evaluateAll((rows) => rows.map((row) => ({
    id: (Array.from(row.querySelector('.source-mark').classList).find((name) => name.startsWith('source-') && name !== 'source-mark') ?? '').slice('source-'.length),
    visible: row.querySelector('input[type="checkbox"]').checked
  })))
  const rowsBeforeDrag = await readRows()
  await managedSources.first().locator('input[type="checkbox"]').uncheck()
  await managedSources.first().locator('.source-drag-handle').focus()
  await window.keyboard.press('ArrowDown')
  if ((await readRows())[1]?.id !== rowsBeforeDrag[0].id) throw new Error('键盘排序未改变界面顺序')
  await window.keyboard.press('ArrowUp')
  if ((await readRows())[0]?.id !== rowsBeforeDrag[0].id) throw new Error('键盘排序未恢复界面顺序')
  // 拖动可拖拽手柄，而非其父级行；验证实际顺序变化后再检查持久化。
  await managedSources.first().locator('.source-drag-handle').dragTo(managedSources.nth(1))
  const rowsAfterDrag = await readRows()
  if (rowsAfterDrag[0]?.id !== rowsBeforeDrag[1].id || rowsAfterDrag[1]?.id !== rowsBeforeDrag[0].id) throw new Error('拖动手柄未改变界面顺序')
  await sourceManager.getByRole('button', { name: '保存设置' }).click()
  if (await sourceCards.count() !== railCount - 1) {
    throw new Error('Hidden platform remained visible on the hotspot wall')
  }
  const visibleAfterSave = railCount - 1
  observed.visibleOnWall = visibleAfterSave
  observed.discovered = sourceCount
  // 拖拽与显隐必须按界面所见落库
  const persistedOrder = await window.evaluate(async () => {
    const data = await window.moliu.hotspots.bootstrap()
    return data.preferences
      .slice()
      .sort((left, right) => left.sortOrder - right.sortOrder)
      .map((preference) => ({ id: preference.sourceId, hidden: preference.hidden }))
  })
  const expectedOrder = rowsAfterDrag.map((row) => ({ id: row.id, hidden: !row.visible }))
  observed.order = persistedOrder.slice(0, 3).map((row) => `${row.id}${row.hidden ? '·隐藏' : ''}`).join(' | ')
  if (!expectedOrder.every((row, index) => persistedOrder[index]?.id === row.id && persistedOrder[index]?.hidden === row.hidden)) {
    throw new Error(`平台顺序或显隐未按拖拽结果保存：期望 ${expectedOrder.slice(0, 3).map((row) => `${row.id}${row.hidden ? '·隐藏' : ''}`).join(' | ')}，实际 ${observed.order}`)
  }

  await window.locator('.hotspot-source-rail').getByRole('button', { name: '知乎', exact: true }).click()
  await window.locator('.hotspot-feed > ol').waitFor({ timeout: 90_000 })
  const readyCount = await window.locator('.hotspot-feed > ol').count()
  if (!readyCount) throw new Error('No embedded hotspot source loaded successfully')

  await capture(window, {
    path: resolve(artifactDir, 'embedded-hotspot-wall.png'),
    fullPage: false,
    animations: 'disabled',
    timeout: 90_000
  })

  const favoriteButton = window.locator('.hot-favorite-button:not(.active)').first()
  await favoriteButton.click()
  await window.getByText('已锁定源数据并加入收藏').waitFor()
  const favoriteRow = window.locator('.hotspot-mini-favorites article').first()
  await favoriteRow.waitFor()
  const favoriteTitle = await favoriteRow.locator('.hotspot-saved-title strong').innerText()
  await favoriteRow.getByRole('button', { name: '归档收藏' }).click()
  await window.getByRole('group', { name: '收藏夹视图' }).getByRole('button', { name: '已归档' }).click()
  await favoriteRow.getByText(favoriteTitle, { exact: true }).waitFor()
  await favoriteRow.getByRole('button', { name: '恢复收藏' }).click()
  await window.getByRole('group', { name: '收藏夹视图' }).getByRole('button', { name: '待处理' }).click()
  await favoriteRow.getByText(favoriteTitle, { exact: true }).waitFor()
  await window.setViewportSize({ width: 1280, height: 1024 })
  await window.locator('.toast-stack').waitFor({ state: 'hidden', timeout: 15_000 })
  await capture(window, {
    path: resolve(artifactDir, 'hotspot-favorites.png'),
    fullPage: false,
    animations: 'disabled',
    timeout: 90_000
  })
  const menu = window.locator('.hotspot-page-actions')
  if (!(await menu.evaluate(el => el.open))) await menu.locator('summary').click()
  await menu.getByRole('button', { name: '导入', exact: true }).click()
  const importDialog = window.getByRole('dialog', { name: '导入热点' })
  const example = await importDialog.locator('.import-format-help code').innerText()
  JSON.parse(example)
  await importDialog.locator('textarea[name="importContent"]').fill(example)
  await importDialog.getByRole('button', { name: '解析预览' }).click()
  await importDialog.getByRole('button', { name: '导入 1 条' }).waitFor()
  await importDialog.getByRole('button', { name: '导入 1 条' }).click()
  await importDialog.waitFor({ state: 'hidden' })
  const imported = await window.evaluate(async () => (await window.moliu.hotspots.listFavorites()).find(item => item.hotItem.title === '新闻标题'))
  if (!imported) throw new Error('热点导入后未进入收藏')
  await window.getByRole('button', { name: '手动添加', exact: true }).click()
  const manualHot = window.getByRole('dialog', { name: '手动添加热点' })
  await manualHot.getByRole('button', { name: '加入收藏' }).click()
  await manualHot.getByRole('alert').getByText('至少填写标题').waitFor()
  await manualHot.getByLabel('标题', { exact: true }).fill('手动热点验收')
  await manualHot.getByLabel('摘要（可选）').fill('用于验证收藏的内容')
  await manualHot.getByRole('button', { name: '加入收藏' }).click()
  await manualHot.waitFor({ state: 'hidden' })
  const manualFavorite = await window.evaluate(async () => (await window.moliu.hotspots.listFavorites()).find(item => item.hotItem.title === '手动热点验收'))
  if (manualFavorite?.hotItem.desc !== '用于验证收藏的内容') throw new Error('手动热点标题或摘要没有保存')
  console.log(`Embedded hotspot smoke passed: ${sourceCount} sources, ${readyCount} loaded so far, favorite locked`)
} catch (error) {
  // 先把真正的失败原因打出来：诊断截图本身也可能超时，绝不能盖掉原始错误
  console.error(error)
  const windows = application.windows()
  if (windows[0]) {
    try {
      await capture(windows[0], {
        path: resolve(artifactDir, 'embedded-hotspot-failure.png'),
        fullPage: false,
        animations: 'disabled',
        timeout: 90_000
      })
    } catch (screenshotError) {
      console.error(`诊断截图失败: ${screenshotError.message}`)
    }
    console.error(`renderer:body: ${(await windows[0].locator('body').innerText()).slice(0, 2_000)}`)
  }
  throw error
} finally {
  await application.close()
}

const database = new DatabaseSync(resolve(userDataDir, 'moliu.db'))
const favoriteRow = database.prepare(`
  SELECT title, raw_json, status FROM hot_favorites LIMIT 1
`).get()
const preferenceRow = database.prepare(`
  SELECT
    COUNT(*) AS preference_count,
    SUM(hidden) AS hidden_count,
    (SELECT source_id FROM hot_source_preferences ORDER BY sort_order ASC LIMIT 1) AS first_source
  FROM hot_source_preferences
`).get()
database.close()
if (!favoriteRow?.title || !favoriteRow.raw_json || favoriteRow.status !== 'active') {
  throw new Error('Locked hotspot favorite or its restored status was not persisted')
}
if (
  preferenceRow?.preference_count !== observed.discovered ||
  preferenceRow.hidden_count !== observed.discovered - observed.visibleOnWall
) {
  throw new Error(`Platform visibility or drag ordering was not persisted：${JSON.stringify({ preferenceRow, observed })}`)
}

const requiredPrefix = `${smokeRoot}${sep}`
if (!userDataDir.startsWith(requiredPrefix)) {
  throw new Error('Refusing to clean an unexpected smoke-test directory')
}
await rm(userDataDir, { recursive: true, force: true })

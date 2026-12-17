// 必须放在首个 import：在 dailyhot-api/winston 等模块加载前装好 stdout 的 EPIPE 兜底，
// 避免控制台管道失效后每写一条日志就弹一次主进程错误框（详见 stdout-guard.ts 内备注）
import './stdout-guard.js'
import { statSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, Menu, dialog, ipcMain, protocol, shell } from 'electron'
import { net } from 'electron'
import { gooseIconBytes } from './services/layout-goose-icons.js'
import { createAppContainer, type AppContainer } from './composition-root.js'
import { configureMainLog, writeMainLog } from './main-log.js'
import { configureDiagnostics, flushDiagnostics, recordDiagnostic } from './diagnostics.js'
import { registerIpc } from './ipc.js'
import { AppTrayController } from './app-tray.js'
import { cancelAllGenerations } from './services/generation-registry.js'
import { currentTaskContext } from './services/task-runner.js'

type AppWithQuitState = typeof app & { isQuitting?: boolean }
const appState = app as AppWithQuitState
appState.isQuitting = false

let container: AppContainer | undefined
/** 加载应用界面的窗口：生成事件只发给它们，不发给渲染检测的测量窗口和第三方登录窗口 */
const appWindows = new Set<BrowserWindow>()

function getPrimaryWindow(): BrowserWindow | undefined {
  for (const window of appWindows) {
    if (!window.isDestroyed()) return window
  }
  return undefined
}

const trayController = new AppTrayController({
  hasActiveWork: () => container?.hasActiveWork() ?? false,
  cancelAllWork: () => { cancelAllGenerations() },
  getMainWindow: getPrimaryWindow,
  createWindow: () => createWindow(),
  isQuitting: () => Boolean(appState.isQuitting),
  markQuitting: () => { appState.isQuitting = true },
  quitApp: () => app.quit()
})

function broadcast(channel: string, payload: unknown): void {
  for (const window of appWindows) {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send(channel, payload)
  }
}

if (process.env.MOLIU_USER_DATA_DIR) {
  app.setPath('userData', process.env.MOLIU_USER_DATA_DIR)
}

// 在 app.whenReady 前即配置主进程日志并注册进程级异常兜底（Req 17.1–17.3）：
// 写入 <userData>/logs/main.log 并保持进程不退出；若异常可归属到正在运行的任务，则将其标为 failed 并释放锁。
configureMainLog(join(app.getPath('userData'), 'logs', 'main.log'))
configureDiagnostics(join(app.getPath('userData'), 'logs', 'diagnostics'))
const startupOperation = randomUUID()

function handleUnhandledProcessError(kind: 'unhandledRejection' | 'uncaughtException', error: unknown): void {
  const detail = error instanceof Error ? (error.stack || error.message) : String(error)
  writeMainLog('error', `[${kind}] ${detail}`)
  recordDiagnostic({ operation: randomUUID(), phase: 'session', outcome: 'failed', code: 'PROCESS_ERROR' })
  const activeTask = currentTaskContext()
  if (activeTask) container?.taskRunner.failTask(activeTask.taskId, error)
}

process.on('unhandledRejection', (reason) => handleUnhandledProcessError('unhandledRejection', reason))
process.on('uncaughtException', (error) => handleUnhandledProcessError('uncaughtException', error))

// 生成图片等本地资源通过自定义协议暴露给渲染层（需在 app ready 前注册）
protocol.registerSchemesAsPrivileged([
  { scheme: 'moliu-asset', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
])

function createWindow(): void {
  const backgroundSmoke = !app.isPackaged && process.env.MOLIU_SMOKE_BACKGROUND === '1'
  const showWindowTitlebar = process.platform === 'win32' && !backgroundSmoke
  // 移除顶部 File/Edit/View/Window 等原生菜单栏（Windows/Linux）
  Menu.setApplicationMenu(null)
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    show: false,
    backgroundColor: '#edf1ec',
    title: '心流',
    icon: join(app.getAppPath(), 'build', process.platform === 'win32' ? 'icon.ico' : 'tray-icon.png'),
    ...(showWindowTitlebar ? {
      titleBarStyle: 'hidden' as const,
      titleBarOverlay: { color: '#edf1ec', symbolColor: '#222b26', height: 32 }
    } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      offscreen: backgroundSmoke,
      backgroundThrottling: !backgroundSmoke
    }
  })
  appWindows.add(window)
  window.on('close', (event) => {
    trayController.handleWindowClose(event, window)
  })
  window.on('closed', () => appWindows.delete(window))

  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  window.webContents.on('did-fail-load', (_event, errorCode, errorDescription, _url, isMainFrame) => {
    console.error('[did-fail-load]', errorCode, errorDescription)
    if (isMainFrame && errorCode !== -3) recordDiagnostic({ operation: randomUUID(), phase: 'renderer', outcome: 'failed', code: 'RENDER_LOAD_FAILED' })
  })
  window.webContents.on('render-process-gone', (_event, details) => {
    console.error('[render-process-gone]', JSON.stringify(details))
    recordDiagnostic({ operation: randomUUID(), phase: 'renderer', outcome: 'interrupted', code: 'RENDERER_GONE' })
  })
  window.once('ready-to-show', () => window.show())

  const rendererUrl = process.env.ELECTRON_RENDERER_URL
  if (rendererUrl) {
    const url = new URL(rendererUrl)
    if (showWindowTitlebar) url.searchParams.set('window-titlebar', '1')
    void window.loadURL(url.href)
  } else {
    void window.loadFile(join(__dirname, '../renderer/index.html'), {
      query: showWindowTitlebar ? { 'window-titlebar': '1' } : undefined
    })
  }
}

const hasLock = app.requestSingleInstanceLock()
if (!hasLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    trayController.showWindow()
  })

  app.whenReady().then(() => {
    recordDiagnostic({ operation: startupOperation, phase: 'session', outcome: 'started' })
    try {
      const dataPath = app.getPath('userData')
      configureMainLog(join(dataPath, 'logs', 'main.log'))
      // 全部服务在组合根中创建一次，IPC 层与后续的一键流水线共用同一套实例（Req 6.1）
      container = createAppContainer({
        dataPath,
        broadcast,
        doubaoSearchEndpoint: process.env.MOLIU_DOUBAO_SEARCH_ENDPOINT || undefined,
        wechatApiBase: process.env.MOLIU_WECHAT_API_BASE || undefined
      })
      registerIpc(container)
      ipcMain.handle('app:reload', () => {
        relaunchApp()
      })
      registerAssetProtocol(container.imagesDir)
      createWindow()
      recordDiagnostic({ operation: startupOperation, phase: 'session', outcome: 'completed' })
      startBuildUpdateWatcher()
    } catch (initError) {
      recordDiagnostic({ operation: startupOperation, phase: 'session', outcome: 'failed', code: 'PROCESS_ERROR' })
      // 初始化失败时窗口还没创建，只写 console 用户只会看到白屏；弹原生错误框并给出数据目录入口
      console.error('[main] initialization failed:', initError)
      const detail = initError instanceof Error ? `${initError.name}: ${initError.message}` : String(initError)
      const userDataPath = app.getPath('userData')
      const choice = dialog.showMessageBoxSync({
        type: 'error',
        title: '心流启动失败',
        message: '心流初始化失败，无法继续启动。',
        detail: `${detail}\n\n数据目录：${userDataPath}`,
        buttons: ['打开数据目录', '退出'],
        defaultId: 1,
        cancelId: 1
      })
      if (choice === 0) void shell.openPath(userDataPath)
      app.exit(1)
    }
    void container?.services.embeddedHotService.start().catch((error) => {
      console.error('Embedded DailyHotApi failed to start:', error)
    })

    app.on('activate', () => {
      if (getPrimaryWindow()) trayController.showWindow()
      else if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  }).catch((readyError) => {
    console.error('[main] app.whenReady failed:', readyError)
  })
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

let diagnosticsFlushed = false
app.on('before-quit', (event) => {
  if (diagnosticsFlushed) return
  appState.isQuitting = true
  stopBuildUpdateWatcher()
  trayController.dispose()
  // 中止在途任务、释放测量窗口、停止内嵌热点服务、关闭数据库（顺序与改造前一致）
  container?.dispose()
  container = undefined
  if (hasLock && !diagnosticsFlushed) {
    event.preventDefault()
    diagnosticsFlushed = true
    let finished = false
    const quit = () => {
      if (finished) return
      finished = true
      clearTimeout(timeout)
      app.quit()
    }
    const timeout = setTimeout(quit, 500)
    void flushDiagnostics().then(quit)
  }
})

let buildWatcherTimer: NodeJS.Timeout | undefined

function relaunchApp(): void {
  if (appState.isQuitting) return
  appState.isQuitting = true
  stopBuildUpdateWatcher()
  app.relaunch()
  app.quit()
}

function readMtimeMs(filePath: string): number {
  try {
    return statSync(filePath).mtimeMs
  } catch {
    return 0
  }
}

/** 源码构建运行模式下监听 out/ 产物变化：主进程更新自动无缝重启，仅前端更新自动刷新页面 */
function startBuildUpdateWatcher(): void {
  if (app.isPackaged || process.env.ELECTRON_RENDERER_URL) return
  const mainEntry = join(__dirname, 'index.js')
  const rendererEntry = join(__dirname, '../renderer/index.html')
  let lastMainMtime = readMtimeMs(mainEntry)
  let lastRendererMtime = readMtimeMs(rendererEntry)
  if (!lastMainMtime && !lastRendererMtime) return

  let pendingRelaunch: NodeJS.Timeout | undefined
  let pendingReload: NodeJS.Timeout | undefined

  buildWatcherTimer = setInterval(() => {
    const nextMainMtime = readMtimeMs(mainEntry)
    const nextRendererMtime = readMtimeMs(rendererEntry)
    if (nextMainMtime > lastMainMtime) {
      lastMainMtime = nextMainMtime
      lastRendererMtime = nextRendererMtime
      if (pendingReload) {
        clearTimeout(pendingReload)
        pendingReload = undefined
      }
      if (pendingRelaunch) clearTimeout(pendingRelaunch)
      pendingRelaunch = setTimeout(() => relaunchApp(), 1500)
      return
    }
    if (nextRendererMtime > lastRendererMtime) {
      lastRendererMtime = nextRendererMtime
      if (pendingReload) clearTimeout(pendingReload)
      pendingReload = setTimeout(() => {
        for (const win of appWindows) {
          if (!win.isDestroyed()) win.webContents.reloadIgnoringCache()
        }
      }, 1000)
    }
  }, 2500)
  buildWatcherTimer.unref()
}

function stopBuildUpdateWatcher(): void {
  if (buildWatcherTimer) {
    clearInterval(buildWatcherTimer)
    buildWatcherTimer = undefined
  }
}

/** moliu-asset://assets/<file> → userData/images/<file>，仅允许读取图片目录内的文件名 */
function registerAssetProtocol(imagesDir: string): void {
  protocol.handle('moliu-asset', (request) => {
    const url = new URL(request.url)
    if (url.hostname !== 'assets') {
      return new Response('Not Found', { status: 404 })
    }
    const fileName = decodeURIComponent(url.pathname.replace(/^\/+/, ''))
    if (!fileName || fileName.includes('/') || fileName.includes('\\') || fileName.includes('..')) {
      return new Response('Not Found', { status: 404 })
    }
    const icon = gooseIconBytes(fileName)
    if (icon) return new Response(new Uint8Array(icon), { headers: { 'Content-Type': 'image/png' } })
    return net.fetch(pathToFileURL(join(imagesDir, fileName)).toString())
  })
}

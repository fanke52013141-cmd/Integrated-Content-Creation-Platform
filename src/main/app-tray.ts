import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app, dialog, Menu, nativeImage, Tray, type NativeImage } from 'electron'

export interface TrayHandle {
  destroy(): void
}

export interface ManagedWindow {
  isDestroyed(): boolean
  isMinimized(): boolean
  restore(): void
  show(): void
  focus(): void
  hide(): void
}

export interface AppTrayOptions {
  hasActiveWork: () => boolean
  cancelAllWork: () => void
  getMainWindow: () => ManagedWindow | undefined
  createWindow: () => void
  isQuitting: () => boolean
  markQuitting: () => void
  quitApp: () => void
  confirmQuitWithActiveWork?: () => boolean
  createTray?: (onShow: () => void, onQuit: () => void) => TrayHandle
}

/**
 * 托盘与关窗后台驻留控制器（Req 13）：
 * - 有在途任务时关窗：隐藏到系统托盘，保持进程与任务继续执行；
 * - 无在途任务时关窗：放行正常关闭，沿用既有退出行为；
 * - 首次进入后台时懒创建托盘，菜单含「显示窗口」「退出」，点击托盘图标同样显示并聚焦主窗口；
 * - 托盘「退出」：有在途任务时先弹原生确认，确认后取消全部任务再退出；无任务直接退出。
 */
export class AppTrayController {
  private tray: TrayHandle | null = null

  constructor(private readonly options: AppTrayOptions) {}

  /**
   * 拦截主窗口 close 事件；返回 true 表示已拦截并转入后台驻留，false 表示放行正常关闭。
   */
  handleWindowClose(event: { preventDefault(): void }, window: Pick<ManagedWindow, 'hide'>): boolean {
    if (this.options.isQuitting()) return false
    if (!this.options.hasActiveWork()) return false
    event.preventDefault()
    window.hide()
    this.ensureTray()
    return true
  }

  /** 首次进入后台时创建托盘，重复调用幂等 */
  ensureTray(): void {
    if (this.tray) return
    const factory = this.options.createTray ?? createElectronTray
    this.tray = factory(
      () => this.showWindow(),
      () => this.requestQuit()
    )
  }

  /** 重新显示并聚焦主窗口；若窗口已销毁则重建 */
  showWindow(): void {
    const window = this.options.getMainWindow()
    if (window && !window.isDestroyed()) {
      if (window.isMinimized()) window.restore()
      window.show()
      window.focus()
      return
    }
    this.options.createWindow()
  }

  /** 托盘「退出」入口：有活动任务时先确认再取消退出，否则直接退出 */
  requestQuit(): void {
    if (this.options.hasActiveWork()) {
      const confirm = this.options.confirmQuitWithActiveWork ?? confirmElectronQuit
      if (!confirm()) return
      this.options.cancelAllWork()
    }
    this.options.markQuitting()
    this.options.quitApp()
  }

  hasTray(): boolean {
    return this.tray !== null
  }

  dispose(): void {
    if (!this.tray) return
    this.tray.destroy()
    this.tray = null
  }
}

function resolveTrayIcon(): NativeImage {
  const file = process.platform === 'win32' ? 'icon.ico' : 'tray-icon.png'
  const candidates = [
    join(app.getAppPath(), 'build', file),
    join(__dirname, '../../build', file)
  ]
  for (const path of candidates) {
    if (!existsSync(path)) continue
    const image = nativeImage.createFromPath(path)
    if (!image.isEmpty()) return image
  }
  return nativeImage.createEmpty()
}

function createElectronTray(onShow: () => void, onQuit: () => void): TrayHandle {
  const tray = new Tray(resolveTrayIcon())
  tray.setToolTip('心流')
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '显示窗口', click: onShow },
    { label: '退出', click: onQuit }
  ]))
  tray.on('click', onShow)
  return tray
}

function confirmElectronQuit(): boolean {
  const choice = dialog.showMessageBoxSync({
    type: 'warning',
    title: '确认退出心流',
    message: '仍有任务正在后台运行',
    detail: '退出将取消全部正在执行的生成或发布任务，确定要退出吗？',
    buttons: ['取消全部任务并退出', '继续后台运行'],
    defaultId: 1,
    cancelId: 1
  })
  return choice === 0
}

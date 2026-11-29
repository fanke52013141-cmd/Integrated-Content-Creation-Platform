import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getAppPath: () => process.cwd() },
  dialog: { showMessageBoxSync: vi.fn(() => 1) },
  Menu: { buildFromTemplate: vi.fn((items) => items) },
  nativeImage: { createFromPath: vi.fn(() => ({ isEmpty: () => false })), createEmpty: vi.fn(() => ({ isEmpty: () => true })) },
  Tray: vi.fn()
}))

import { AppTrayController, type ManagedWindow } from '../src/main/app-tray.js'

function createHarness(initial: { active?: boolean; confirmQuit?: boolean; minimized?: boolean } = {}) {
  let active = initial.active ?? false
  let quitting = false
  const win: ManagedWindow = {
    isDestroyed: vi.fn(() => false),
    isMinimized: vi.fn(() => Boolean(initial.minimized)),
    restore: vi.fn(),
    show: vi.fn(),
    focus: vi.fn(),
    hide: vi.fn()
  }
  const createWindow = vi.fn()
  const cancelAllWork = vi.fn()
  const quitApp = vi.fn()
  const confirmQuitWithActiveWork = vi.fn(() => initial.confirmQuit ?? true)
  const trayDestroy = vi.fn()
  let trayHandlers: { onShow: () => void; onQuit: () => void } | null = null
  const createTray = vi.fn((onShow: () => void, onQuit: () => void) => {
    trayHandlers = { onShow, onQuit }
    return { destroy: trayDestroy }
  })

  const controller = new AppTrayController({
    hasActiveWork: () => active,
    cancelAllWork,
    getMainWindow: () => win,
    createWindow,
    isQuitting: () => quitting,
    markQuitting: () => { quitting = true },
    quitApp,
    confirmQuitWithActiveWork,
    createTray
  })

  return {
    controller,
    win,
    createWindow,
    cancelAllWork,
    quitApp,
    confirmQuitWithActiveWork,
    createTray,
    trayDestroy,
    setActive: (value: boolean) => { active = value },
    isQuitting: () => quitting,
    triggerTrayShow: () => trayHandlers?.onShow(),
    triggerTrayQuit: () => trayHandlers?.onQuit()
  }
}

describe('AppTrayController (Req 13)', () => {
  it('有在途任务时关闭窗口：阻止关闭、隐藏窗口并首次创建托盘（Req 13.1, 13.2）', () => {
    const h = createHarness({ active: true })
    const event = { preventDefault: vi.fn() }
    expect(h.controller.handleWindowClose(event, h.win)).toBe(true)
    expect(event.preventDefault).toHaveBeenCalledTimes(1)
    expect(h.win.hide).toHaveBeenCalledTimes(1)
    expect(h.createTray).toHaveBeenCalledTimes(1)
    expect(h.controller.hasTray()).toBe(true)

    // 再次关窗进入后台，不重复创建托盘
    expect(h.controller.handleWindowClose(event, h.win)).toBe(true)
    expect(h.createTray).toHaveBeenCalledTimes(1)
  })

  it('无在途任务时关闭窗口：不拦截、不创建托盘，沿用现状退出（Req 13.4）', () => {
    const h = createHarness({ active: false })
    const event = { preventDefault: vi.fn() }
    expect(h.controller.handleWindowClose(event, h.win)).toBe(false)
    expect(event.preventDefault).not.toHaveBeenCalled()
    expect(h.win.hide).not.toHaveBeenCalled()
    expect(h.createTray).not.toHaveBeenCalled()
  })

  it('点击托盘或「显示窗口」重新显示并聚焦主窗口（Req 13.3）', () => {
    const h = createHarness({ active: true, minimized: true })
    h.controller.handleWindowClose({ preventDefault: vi.fn() }, h.win)
    h.triggerTrayShow()
    expect(h.win.restore).toHaveBeenCalledTimes(1)
    expect(h.win.show).toHaveBeenCalledTimes(1)
    expect(h.win.focus).toHaveBeenCalledTimes(1)
  })

  it('托盘「退出」在有在途任务时先确认：取消确认则保持运行，确认后取消全部任务再退出（Req 13.5）', () => {
    const rejected = createHarness({ active: true, confirmQuit: false })
    rejected.controller.handleWindowClose({ preventDefault: vi.fn() }, rejected.win)
    rejected.triggerTrayQuit()
    expect(rejected.confirmQuitWithActiveWork).toHaveBeenCalledTimes(1)
    expect(rejected.cancelAllWork).not.toHaveBeenCalled()
    expect(rejected.quitApp).not.toHaveBeenCalled()
    expect(rejected.isQuitting()).toBe(false)

    const confirmed = createHarness({ active: true, confirmQuit: true })
    confirmed.controller.handleWindowClose({ preventDefault: vi.fn() }, confirmed.win)
    confirmed.triggerTrayQuit()
    expect(confirmed.confirmQuitWithActiveWork).toHaveBeenCalledTimes(1)
    expect(confirmed.cancelAllWork).toHaveBeenCalledTimes(1)
    expect(confirmed.isQuitting()).toBe(true)
    expect(confirmed.quitApp).toHaveBeenCalledTimes(1)

    // 进入退出流程后，窗口 close 不再被拦截
    const event = { preventDefault: vi.fn() }
    expect(confirmed.controller.handleWindowClose(event, confirmed.win)).toBe(false)
    expect(event.preventDefault).not.toHaveBeenCalled()
  })

  it('托盘「退出」在无在途任务时直接退出，不弹确认框（Req 13.6）', () => {
    const h = createHarness({ active: true })
    h.controller.handleWindowClose({ preventDefault: vi.fn() }, h.win)
    h.setActive(false)
    h.triggerTrayQuit()
    expect(h.confirmQuitWithActiveWork).not.toHaveBeenCalled()
    expect(h.cancelAllWork).not.toHaveBeenCalled()
    expect(h.isQuitting()).toBe(true)
    expect(h.quitApp).toHaveBeenCalledTimes(1)
  })

  it('dispose 销毁托盘且可安全重复调用（Req 13.7）', () => {
    const h = createHarness({ active: true })
    h.controller.handleWindowClose({ preventDefault: vi.fn() }, h.win)
    h.controller.dispose()
    h.controller.dispose()
    expect(h.trayDestroy).toHaveBeenCalledTimes(1)
    expect(h.controller.hasTray()).toBe(false)
  })

  it('build/tray-icon.png 为有效的 32x32 PNG 图标资源', () => {
    const png = readFileSync(join(process.cwd(), 'build', 'tray-icon.png'))
    expect(png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).toBe(true)
    expect(png.readUInt32BE(16)).toBe(32)
    expect(png.readUInt32BE(20)).toBe(32)
  })
})

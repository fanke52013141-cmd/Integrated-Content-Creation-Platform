import { BrowserWindow } from 'electron'
import { buildRenderCheckDocument, MEASURE_SCRIPT } from '../../shared/render-measure.js'
import type { LayoutRenderIssue } from '../../shared/render-measure.js'

/**
 * 渲染级排版检测（阶段四）：在真实浏览器环境里测量排版稿。
 *
 * 为什么不用 puppeteer：Electron 自带 Chromium，隐藏 BrowserWindow 即可，
 * 不给安装包增加几百 MB 依赖。静态校验器（layout-validator）查"写法"，
 * 这里查"真实渲染"——溢出、叠字这类静态正则测不出的问题。
 *
 * 无人值守兜底（Req 17.4–17.7）：
 * - 模块级单例复用，所有检测请求经串行队列一次只执行一个；
 * - 单次检测以 30s 超时包裹，超时即销毁测量窗口、释放队列占用，不无限期挂起；
 * - 每次检测前若测量窗口已销毁或上次加载/执行失败，则重建后再检测；
 * - 检测到渲染问题即阻止推送的判定不变。
 */

export const DEFAULT_RENDER_CHECK_TIMEOUT_MS = 30_000

export interface MeasureWindowLike {
  isDestroyed(): boolean
  destroy(): void
  loadURL(url: string): Promise<void>
  webContents: {
    executeJavaScript(code: string): Promise<unknown>
    on?(event: string, listener: (...args: unknown[]) => void): void
  }
}

export interface LayoutRenderCheckerOptions {
  createWindow?: () => MeasureWindowLike
  timeoutMs?: number
}

function createElectronMeasureWindow(): MeasureWindowLike {
  return new BrowserWindow({
    show: false,
    width: 375,
    height: 800,
    webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true }
  })
}

export class LayoutRenderChecker {
  private measureWindow: MeasureWindowLike | null = null
  private needsRebuild = false
  private queue: Promise<void> = Promise.resolve()
  private readonly createWindow: () => MeasureWindowLike
  private readonly timeoutMs: number

  constructor(options: LayoutRenderCheckerOptions = {}) {
    this.createWindow = options.createWindow ?? createElectronMeasureWindow
    this.timeoutMs = options.timeoutMs ?? DEFAULT_RENDER_CHECK_TIMEOUT_MS
  }

  /** 串行执行渲染检测，一次只处理一个请求（Req 17.4） */
  check(html: string): Promise<LayoutRenderIssue[]> {
    const run = this.queue.then(() => this.runOnceWithTimeout(html))
    this.queue = run.then(() => undefined, () => undefined)
    return run
  }

  /** 应用退出时销毁测量窗口 */
  dispose(): void {
    this.destroyWindow()
  }

  private destroyWindow(): void {
    if (this.measureWindow && !this.measureWindow.isDestroyed()) {
      try { this.measureWindow.destroy() } catch { /* ignore */ }
    }
    this.measureWindow = null
    this.needsRebuild = false
  }

  private async ensureMeasureWindow(): Promise<MeasureWindowLike> {
    if (this.measureWindow && !this.measureWindow.isDestroyed() && !this.needsRebuild) {
      return this.measureWindow
    }
    this.destroyWindow()
    const window = this.createWindow()
    this.measureWindow = window
    this.needsRebuild = false
    window.webContents.on?.('did-fail-load', () => { this.needsRebuild = true })
    window.webContents.on?.('render-process-gone', () => { this.needsRebuild = true })
    try {
      await window.loadURL('about:blank')
      return window
    } catch (error) {
      this.needsRebuild = true
      this.destroyWindow()
      throw error
    }
  }

  private async runOnceWithTimeout(html: string): Promise<LayoutRenderIssue[]> {
    let timer: ReturnType<typeof setTimeout> | undefined
    let timedOut = false
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        timedOut = true
        this.needsRebuild = true
        this.destroyWindow()
        reject(new Error(`渲染检测超时（超过 ${Math.round(this.timeoutMs / 1000)} 秒），请稍后重试`))
      }, this.timeoutMs)
    })

    try {
      return await Promise.race([this.runOnce(html), timeoutPromise])
    } catch (error) {
      if (!timedOut && (!this.measureWindow || this.measureWindow.isDestroyed())) {
        this.needsRebuild = true
      }
      throw error
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }

  private async runOnce(html: string): Promise<LayoutRenderIssue[]> {
    const window = await this.ensureMeasureWindow()
    // document.write 写入测量文档（排版稿可到 1MB，data: URL 导航有长度风险，write 更稳）
    await window.webContents.executeJavaScript(
      `(() => { document.open(); document.write(${JSON.stringify(buildRenderCheckDocument(html))}); document.close(); })()`
    )
    // 等两帧：布局与图片占位稳定后再测量（不等待外网图片，避免外网慢拖住推送）
    await window.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    const issues = await window.webContents.executeJavaScript(MEASURE_SCRIPT)
    return Array.isArray(issues) ? issues as LayoutRenderIssue[] : []
  }
}

const defaultChecker = new LayoutRenderChecker()

/** 应用退出时销毁测量窗口 */
export function disposeLayoutRenderChecker(): void {
  defaultChecker.dispose()
}

export function checkLayoutRendering(html: string): Promise<LayoutRenderIssue[]> {
  return defaultChecker.check(html)
}

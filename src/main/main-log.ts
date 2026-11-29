import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

/**
 * 主进程日志（Main_Log）。默认只写控制台；App_Shell 启动后调用 configureMainLog
 * 指定 <userData>/logs/main.log，此后同时追加写入文件。写文件失败不影响主流程。
 */
let logFile: string | undefined

export type MainLogLevel = 'info' | 'warn' | 'error'

export function configureMainLog(filePath: string | undefined): void {
  logFile = filePath
}

export function writeMainLog(level: MainLogLevel, message: string): void {
  const line = `${new Date().toISOString()} [${level}] ${message}`
  if (level === 'error') console.error(line)
  else if (level === 'warn') console.warn(line)
  else console.log(line)
  if (!logFile) return
  try {
    mkdirSync(dirname(logFile), { recursive: true })
    appendFileSync(logFile, `${line}\n`, 'utf-8')
  } catch {
    // 日志写入失败（磁盘满、权限）不能拖垮主流程
  }
}
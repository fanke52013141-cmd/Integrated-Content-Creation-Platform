import { z } from 'zod'
import type { IpcMainInvokeEvent } from 'electron'
import type { AppDatabase } from './database.js'
import type { ModelRouteStore } from './services/model-route-store.js'
import { readGlobalTextPricing, saveGlobalTextPricing } from './services/text-pricing.js'

type RegisterHandler = (channel: string, listener: (event: IpcMainInvokeEvent, ...args: any[]) => unknown) => void

const price = z.number().min(0).max(100_000)
const stageSchema = z.string().trim().regex(/^[a-z0-9][a-z0-9.-]{0,59}$/, '无效的环节标识')

/** 应用设置相关 IPC：文本参考单价与各环节默认模型（数据存放在主进程 Settings_Store，随数据库备份） */
export function registerSettingsIpc(handle: RegisterHandler, database: AppDatabase, modelRoutes: ModelRouteStore): void {
  handle('settings:text-pricing:get', () => readGlobalTextPricing(database.settings))
  handle('settings:text-pricing:save', (_event, raw: unknown) => {
    const input = z.object({ inputPerMillion: price, outputPerMillion: price }).parse(raw)
    saveGlobalTextPricing(database.settings, input)
  })
  handle('settings:model-route:save', (_event, raw: unknown) => {
    const input = z.object({
      stage: stageSchema,
      providerId: z.string().trim().min(1).max(120),
      model: z.string().trim().min(1).max(160)
    }).parse(raw)
    modelRoutes.save(input.stage, { providerId: input.providerId, model: input.model })
  })
}
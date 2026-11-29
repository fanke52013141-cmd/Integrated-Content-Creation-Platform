import type { AppDatabase } from '../database.js'
import { availableImageModels, availableModels } from '../../shared/model-options.js'
import { modelRouteSetting, type ModelRouteSetting } from '../repositories/settings-catalog.js'

export type ModelCapability = 'text' | 'image'

/**
 * 各环节默认模型（Model_Route_Store，Req 12）。
 * 渲染层每个环节当前生效的模型会同步写进来；主进程（后续的一键流水线）据此解析某环节该用哪个模型。
 * 解析时只返回当前可用的模型（已启用、具备所需能力、凭据可用），规则与渲染层下拉框一致。
 */
export class ModelRouteStore {
  constructor(private readonly database: AppDatabase) {}

  save(stage: string, target: ModelRouteSetting): void {
    this.database.settings.write(modelRouteSetting(stage), target)
  }

  clear(stage: string): void {
    this.database.settings.remove(modelRouteSetting(stage).key)
  }

  /** 已保存的原始路由（不检查可用性） */
  saved(stage: string): ModelRouteSetting | null {
    return this.database.settings.read(modelRouteSetting(stage))
  }

  /** 解析环节实际可用的模型：已保存且可用则用之；否则回退到该类别的默认模型或首个可用模型；都没有返回 null */
  resolve(stage: string, capability: ModelCapability): ModelRouteSetting | null {
    const providers = this.database.listProviders()
    const options = capability === 'image' ? availableImageModels(providers) : availableModels(providers)
    const saved = this.saved(stage)
    if (saved && options.some(({ provider, model }) => provider.id === saved.providerId && model.modelId === saved.model)) return saved
    const fallback = options.find(({ model }) => model.isDefault) ?? options[0]
    return fallback ? { providerId: fallback.provider.id, model: fallback.model.modelId } : null
  }
}
import type { SettingsRepository } from '../repositories/settings-repository.js'
import { USAGE_LIMIT_SETTING } from '../repositories/settings-catalog.js'

/** 全局文本参考单价在 usage-limit.textPricing 中使用的键（按模型单独设置的单价以模型 ID 为键） */
export const GLOBAL_TEXT_PRICING_KEY = '*'

export interface TextPricing {
  /** 元 / 百万输入 Token */
  inputPerMillion: number
  /** 元 / 百万输出 Token */
  outputPerMillion: number
}

export function readGlobalTextPricing(settings: SettingsRepository): TextPricing {
  const price = settings.read(USAGE_LIMIT_SETTING).textPricing[GLOBAL_TEXT_PRICING_KEY]
  return { inputPerMillion: price?.inPerM ?? 0, outputPerMillion: price?.outPerM ?? 0 }
}

/** 只改全局单价，保留用量上限的其他配置与按模型单价；不合法的值由设置校验拒绝 */
export function saveGlobalTextPricing(settings: SettingsRepository, pricing: TextPricing): void {
  const current = settings.read(USAGE_LIMIT_SETTING)
  settings.write(USAGE_LIMIT_SETTING, {
    ...current,
    textPricing: {
      ...current.textPricing,
      [GLOBAL_TEXT_PRICING_KEY]: { inPerM: pricing.inputPerMillion, outPerM: pricing.outputPerMillion }
    }
  })
}
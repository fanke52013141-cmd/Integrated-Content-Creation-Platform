import { z } from 'zod'
import type { SettingDefinition } from './settings-repository.js'

/**
 * 应用设置键目录：每个键都带校验规则与默认值。默认值来自 pipeline-readiness 规格中
 * 的待确认决策（并发 text 3 / image 2、熔断 5 次 / 5 分钟、用量上限默认关闭）。
 */

const slotCount = z.number().int().min(1).max(10)
export const concurrencySchema = z.object({ text: slotCount, image: slotCount })
export type ConcurrencySettings = z.infer<typeof concurrencySchema>

/** 任务级并发槽位（Generation_Registry） */
export const CONCURRENCY_SETTING: SettingDefinition<ConcurrencySettings> = {
  key: 'concurrency',
  schema: concurrencySchema,
  fallback: { text: 3, image: 2 }
}

/**
 * 每个供应商同时在途的模型请求数（Provider_Limiter）。默认高于任务级槽位：
 * 一个批次（如同时生成 3 个候选）占满后，界面上的选区改写、标题摘要等快捷操作仍能立即执行。
 */
export const PROVIDER_CONCURRENCY_SETTING: SettingDefinition<ConcurrencySettings> = {
  key: 'provider-concurrency',
  schema: concurrencySchema,
  fallback: { text: 6, image: 3 }
}

const textPrice = z.object({ inPerM: z.number().min(0).max(100_000), outPerM: z.number().min(0).max(100_000) })
const moneyCap = z.number().positive().max(1_000_000).nullable()
const tokenCap = z.number().int().positive().nullable()

export const usageLimitSchema = z.object({
  enabled: z.boolean(),
  dailyCapCny: moneyCap,
  perTaskCapCny: moneyCap,
  dailyTokenCap: tokenCap,
  perTaskTokenCap: tokenCap,
  /** 文本参考单价（元/百万 Token），按模型 ID；键「*」表示未单独设置时的全局单价 */
  textPricing: z.record(z.string(), textPrice)
})
export type UsageLimitSettings = z.infer<typeof usageLimitSchema>

/** 用量上限（Usage_Guard）：默认关闭，关闭时全部放行 */
export const USAGE_LIMIT_SETTING: SettingDefinition<UsageLimitSettings> = {
  key: 'usage-limit',
  schema: usageLimitSchema,
  fallback: { enabled: false, dailyCapCny: null, perTaskCapCny: null, dailyTokenCap: null, perTaskTokenCap: null, textPricing: {} }
}

export const circuitBreakerSchema = z.object({
  failureThreshold: z.number().int().min(1).max(100),
  cooldownMs: z.number().int().min(1_000).max(3_600_000)
})
export type CircuitBreakerSettings = z.infer<typeof circuitBreakerSchema>

/** 供应商熔断（Circuit_Breaker） */
export const CIRCUIT_BREAKER_SETTING: SettingDefinition<CircuitBreakerSettings> = {
  key: 'circuit-breaker',
  schema: circuitBreakerSchema,
  fallback: { failureThreshold: 5, cooldownMs: 300_000 }
}

export const modelRouteSchema = z.object({
  providerId: z.string().trim().min(1).max(120),
  model: z.string().trim().min(1).max(160)
})
export type ModelRouteSetting = z.infer<typeof modelRouteSchema>

const STAGE_PATTERN = /^[a-z0-9][a-z0-9.-]{0,59}$/

/** 某个环节的默认模型（Model_Route_Store），键形如 model-route:article.generate；未设置时为 null */
export function modelRouteSetting(stage: string): SettingDefinition<ModelRouteSetting | null> {
  if (!STAGE_PATTERN.test(stage)) throw new Error(`无效的环节标识：${stage}`)
  return { key: `model-route:${stage}`, schema: modelRouteSchema.nullable(), fallback: null }
}
export const writingSkillInput = z.object({
  name: z.string().trim().min(1).max(100),
  content: z.string().trim().min(1).max(16_000)
})

export const WRITING_SKILLS_SETTING: SettingDefinition<import('../../shared/contracts.js').WritingSkill[]> = {
  key: 'writing-skills',
  schema: z.array(writingSkillInput.extend({ id: z.uuid() })).max(12),
  fallback: []
}

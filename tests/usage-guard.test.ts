import { describe, expect, it } from 'vitest'
import { UsageGuard, type UsageLedger } from '../src/main/gateway/usage-guard.js'
import { USAGE_LIMIT_SETTING, type UsageLimitSettings } from '../src/main/repositories/settings-catalog.js'

type Row = { providerId: string | null; model: string; promptTokens: number; completionTokens: number }

function make(overrides: Partial<UsageLimitSettings>, data: { daily?: Row[]; task?: Row[] }, now = new Date(2026, 10, 29, 19, 0, 0)) {
  const queries: Array<{ since?: string; taskId?: string }> = []
  const ledger: UsageLedger = {
    aggregateModelUsage: (filter) => {
      queries.push(filter)
      return (filter.taskId ? data.task : data.daily) ?? []
    }
  }
  const guard = new UsageGuard(ledger, () => ({ ...USAGE_LIMIT_SETTING.fallback, ...overrides }), () => now)
  return { guard, queries }
}

const big: Row[] = [{ providerId: 'p', model: 'm', promptTokens: 1_000_000, completionTokens: 1_000_000 }]

describe('UsageGuard (Req 10)', () => {
  it('默认关闭时全部放行且不查台账', () => {
    const { guard, queries } = make({}, { daily: big })
    expect(() => guard.precheck({ taskId: 't', origin: 'background' })).not.toThrow()
    expect(guard.willExceed({ taskId: 't' }).exceeded).toBe(false)
    expect(queries).toHaveLength(0)
  })

  it('后台任务超每日金额上限抛 UsageLimitError，提示因超出用量上限暂停', () => {
    const { guard } = make({ enabled: true, dailyCapCny: 10, textPricing: { '*': { inPerM: 2, outPerM: 8 } } }, { daily: big })
    expect(() => guard.precheck({ taskId: 't', origin: 'background' })).toThrowError(
      expect.objectContaining({ kind: 'UsageLimitError', message: expect.stringContaining('因超出用量上限暂停') })
    )
  })

  it('界面任务超限不抛错，willExceed 返回需确认', () => {
    const { guard } = make({ enabled: true, dailyCapCny: 10, textPricing: { '*': { inPerM: 2, outPerM: 8 } } }, { daily: big })
    expect(() => guard.precheck({ taskId: 't', origin: 'ui' })).not.toThrow()
    expect(() => guard.precheck()).not.toThrow()
    expect(guard.willExceed({ taskId: 't', origin: 'ui' })).toMatchObject({ exceeded: true, scope: 'daily' })
  })

  it('未超限放行；模型单价优先于全局单价', () => {
    const rows: Row[] = [{ providerId: 'p', model: 'cheap', promptTokens: 1_000_000, completionTokens: 0 }]
    const pricing = { '*': { inPerM: 100, outPerM: 100 }, cheap: { inPerM: 1, outPerM: 1 } }
    const { guard } = make({ enabled: true, dailyCapCny: 5, textPricing: pricing }, { daily: rows })
    expect(guard.willExceed().exceeded).toBe(false)
  })

  it('单价缺失时改用 token 上限，金额上限不生效', () => {
    const { guard } = make({ enabled: true, dailyCapCny: 0.01, dailyTokenCap: 3_000_000 }, { daily: big })
    expect(guard.willExceed().exceeded).toBe(false)
    const strict = make({ enabled: true, dailyCapCny: 0.01, dailyTokenCap: 1_500_000 }, { daily: big })
    expect(strict.guard.willExceed()).toMatchObject({ exceeded: true, scope: 'daily' })
  })

  it('单任务 token 上限只看当前任务', () => {
    const { guard, queries } = make({ enabled: true, perTaskTokenCap: 1000 }, { daily: [], task: [{ providerId: 'p', model: 'm', promptTokens: 800, completionTokens: 300 }] })
    expect(guard.willExceed({ taskId: 'task-1' })).toMatchObject({ exceeded: true, scope: 'task' })
    expect(queries.some(query => query.taskId === 'task-1')).toBe(true)
    expect(guard.willExceed().exceeded).toBe(false)
  })

  it('当日统计从本地时区自然日零点起算', () => {
    const { guard, queries } = make({ enabled: true, dailyTokenCap: 1 }, { daily: [] }, new Date(2026, 10, 29, 23, 59, 0))
    guard.willExceed()
    expect(queries[0].since).toBe(new Date(2026, 10, 29, 0, 0, 0).toISOString())
  })
})

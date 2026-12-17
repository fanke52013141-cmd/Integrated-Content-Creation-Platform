import type { FilterHotspotsResult, HotItem } from './contracts.js'

export const HOTSPOT_FILTER_BATCH_SIZE = 30
export const HOTSPOT_FILTER_MAX_ITEMS = 200

export function hotspotIdentity(item: Pick<HotItem, 'id' | 'source'>): string {
  return JSON.stringify([item.source, item.id])
}

/** 补评只允许填充原来未评估的同一热点，不能覆盖已核验结果或跨账号版本混写。 */
export function mergeHotspotFilterRetry(previous: FilterHotspotsResult, retry: FilterHotspotsResult): FilterHotspotsResult {
  if (previous.accountId !== retry.accountId || previous.accountVersionId !== retry.accountVersionId || previous.providerId !== retry.providerId) {
    throw new Error('筛选基线已变化，原结果仍然保留；请按新账号定位重新筛选。')
  }
  const verified = new Set(previous.assessments.map(({ hotItem }) => hotspotIdentity(hotItem)))
  const completed = new Map(retry.assessments.map(item => [hotspotIdentity(item.hotItem), item]))
  const pending = new Map(retry.unassessed.map(item => [hotspotIdentity(item.hotItem), item]))
  const recovered: FilterHotspotsResult['assessments'] = []
  const remaining = previous.unassessed.flatMap(item => {
    const id = hotspotIdentity(item.hotItem)
    const next = completed.get(id)
    if (verified.has(id)) return []
    if (next) {
      recovered.push({ ...next, hotItem: item.hotItem })
      return []
    }
    return [pending.has(id) ? { ...item, issue: pending.get(id)!.issue } : item]
  })
  return {
    ...previous,
    latencyMs: previous.latencyMs + retry.latencyMs,
    assessments: [...previous.assessments, ...recovered],
    unassessed: remaining
  }
}

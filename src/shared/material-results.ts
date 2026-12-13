import type { MaterialSearchResult, MaterialSearchWebResult, MaterialSearchImageResult } from './contracts.js'

type SearchItem = MaterialSearchWebResult | MaterialSearchImageResult

/** 按保存接口的来源 + 外部 ID 去重。批量按钮计数和实际提交必须用同一份候选。 */
export function savableResults(search: MaterialSearchResult | undefined, savedKeys: ReadonlySet<string>): SearchItem[] {
  if (!search) return []
  const seen = new Set(savedKeys)
  const items: SearchItem[] = []
  for (const result of search.results) {
    const key = `doubao_${search.type}:${result.id}`
    if (seen.has(key)) continue
    if (search.type === 'web' && (!('summary' in result) || !result.summary.trim())) continue
    seen.add(key)
    items.push(result)
    if (search.type === 'web' && items.length === 10) break
  }
  return items
}

import type { HotFavorite, Topic, TopicSchemaField } from './contracts.js'

export const MAX_TOPIC_SEEDS = 10
export const MAX_TOPIC_FAVORITES = 30
export const MAX_TOPIC_ACCOUNTS = 10
export const LEGACY_TOPIC_SEED = 'moliu:draft:topic-seed'

export interface TopicDraft {
  seedKeyword: string
  favoriteIds: string[]
  /** 未设置 = 沿用当前账号；空数组 = 明确选择通用创作。不可混用。 */
  accountIds?: string[]
  savedIdeaId?: string
  count?: number
  poolMode?: 'round-robin' | 'exhaustive'
}

export function topicDraftKey(accountId?: string): string {
  return `moliu:draft:topic-composer:${accountId ?? 'general'}`
}

/** 账号是草稿的边界。旧版本的全局关键词没有归属，不能自动拼到当前账号或新热点。 */
export function readTopicDraft(storage: Pick<Storage, 'getItem'>, accountId?: string): TopicDraft {
  try {
    const value = JSON.parse(storage.getItem(topicDraftKey(accountId)) ?? 'null')
    if (typeof value?.seedKeyword === 'string' && Array.isArray(value.favoriteIds) &&
        value.favoriteIds.every((id: unknown) => typeof id === 'string')) {
      const draft: TopicDraft = { seedKeyword: value.seedKeyword, favoriteIds: [...new Set<string>(value.favoriteIds)] }
      if (value.accountIds !== undefined) {
        if (!Array.isArray(value.accountIds) || !value.accountIds.every((id: unknown) => typeof id === 'string' && id.trim())) {
          return { seedKeyword: '', favoriteIds: [] }
        }
        draft.accountIds = [...new Set<string>(value.accountIds)]
      }
      if (typeof value.savedIdeaId === 'string' && value.savedIdeaId) draft.savedIdeaId = value.savedIdeaId
      if (Number.isInteger(value.count) && value.count >= 1 && value.count <= 5) draft.count = value.count
      if (value.poolMode === 'round-robin' || value.poolMode === 'exhaustive') draft.poolMode = value.poolMode
      return draft
    }
  } catch { /* 无法解析的旧缓存不参与生成 */ }
  return { seedKeyword: '', favoriteIds: [] }
}

export function writeTopicDraft(storage: Pick<Storage, 'setItem' | 'removeItem'>, accountId: string | undefined, draft: TopicDraft): void {
  const key = topicDraftKey(accountId)
  if (!draft.seedKeyword && !draft.favoriteIds.length && !draft.accountIds && !draft.count && !draft.poolMode) storage.removeItem(key)
  else storage.setItem(key, JSON.stringify(draft))
}

/** 只去除本输入框已保存的同一想法，避免误伤其他同名选题、编辑后的正文及另一个账号。 */
export function ideaAlreadySaved(draft: TopicDraft, accountIds: Set<string>, topics: Topic[]): boolean {
  if (!draft.savedIdeaId) return false
  const saved = topics.find(topic => topic.id === draft.savedIdeaId)
  const seeds = topicSeedLines(draft.seedKeyword)
  return Boolean(saved && seeds.length === 1 && saved.seedKeyword === seeds[0] &&
    saved.accountIds.length === accountIds.size && saved.accountIds.every(id => accountIds.has(id)) &&
    saved.relatedHotIds.length === draft.favoriteIds.length && saved.relatedHotIds.every(id => draft.favoriteIds.includes(id)))
}

export function topicSeedLines(text: string): string[] {
  return [...new Set(text.split('\n').map((line) => line.trim()).filter(Boolean))]
}

export function topicInputError(seeds: string[], favoriteCount: number, accountCount: number): string {
  if (seeds.length > MAX_TOPIC_SEEDS) return `已输入 ${seeds.length} 个不同主题，单次最多 ${MAX_TOPIC_SEEDS} 个。请分批生成，原文已保留。`
  if (seeds.some((seed) => seed.length > 4000)) return '单个主题不能超过 4000 个字符，请缩短后再试。'
  if (favoriteCount > MAX_TOPIC_FAVORITES) return `单次最多关联 ${MAX_TOPIC_FAVORITES} 条热点，请减少勾选。`
  if (accountCount > MAX_TOPIC_ACCOUNTS) return `单次最多选择 ${MAX_TOPIC_ACCOUNTS} 个账号，请减少勾选。`
  return ''
}

export function topicFromFavorites(favorites: HotFavorite[]): TopicDraft {
  if (favorites.length > MAX_TOPIC_FAVORITES) throw new Error(`单次最多关联 ${MAX_TOPIC_FAVORITES} 条热点`)
  return {
    seedKeyword: favorites.slice(0, 3).map(({ hotItem }) => hotItem.title.trim().replace(/\s+/g, ' ')).join('；'),
    favoriteIds: favorites.map((item) => item.id)
  }
}

export function replacesTopicDraft(previous: TopicDraft, next: TopicDraft): boolean {
  if (!previous.seedKeyword.trim() && !previous.favoriteIds.length) return false
  return previous.seedKeyword !== next.seedKeyword || previous.favoriteIds.length !== next.favoriteIds.length ||
    previous.favoriteIds.some((id) => !next.favoriteIds.includes(id))
}

export function topicTitleField(schema: TopicSchemaField[]): string {
  if (schema.some((field) => field.name === '选题主题')) return '选题主题'
  return [...schema].sort((a, b) => a.sortOrder - b.sortOrder)[0]?.name || '选题主题'
}

export function filterTopicList(topics: Topic[], library: boolean, currentOnly: boolean, accountId: string | undefined, query: string): Topic[] {
  const term = query.trim().toLowerCase()
  return topics.filter((topic) => {
    if (Boolean(topic.isInLibrary) !== library) return false
    if (currentOnly && !topic.accountIds.includes(accountId ?? '')) return false
    const title = topic.fields['选题主题'] || Object.values(topic.fields)[0] || ''
    return !term || title.toLowerCase().includes(term) || topic.seedKeyword.toLowerCase().includes(term)
  })
}

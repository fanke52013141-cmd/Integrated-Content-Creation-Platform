import { describe, expect, it } from 'vitest'
import type { HotFavorite, Topic, TopicSchemaField } from '../src/shared/contracts.js'
import { accountDraftKey, readAccountDraft } from '../src/shared/account-draft.js'
import {
  filterTopicList, LEGACY_TOPIC_SEED, readTopicDraft, replacesTopicDraft,
  topicDraftKey, topicFromFavorites, topicInputError, topicSeedLines, topicTitleField, writeTopicDraft
} from '../src/shared/topic-composer.js'

function storage() {
  const m = new Map<string, string>()
  return {
    setItem: (key: string, value: string) => { m.set(key, value) },
    getItem: (key: string) => m.get(key) ?? null,
    removeItem: (key: string) => { m.delete(key) }
  }
}

const hot = (id: string, title: string) => ({ id, hotItem: { title } } as HotFavorite)
const a = { seedKeyword: '食堂', favoriteIds: ['lunch'] }
const b = { seedKeyword: '公交', favoriteIds: ['bus'] }
const empty = { seedKeyword: '', favoriteIds: [] }

describe('账号和热点随选题上下文交接', () => {
  it('通用、甲、乙三份草稿分别恢复，旧版无主关键词不能污染新主题', () => {
    const store = storage()
    store.setItem(LEGACY_TOPIC_SEED, '旧版全局草稿')
    writeTopicDraft(store, '甲', a)
    expect(readTopicDraft(store, '乙')).toEqual(empty)
    expect(readTopicDraft(store)).toEqual(empty)
    writeTopicDraft(store, '乙', b)
    writeTopicDraft(store, undefined, { seedKeyword: '通用', favoriteIds: [] })
    expect(readTopicDraft(store, '甲')).toEqual(a)
    expect(readTopicDraft(store, '乙')).toEqual(b)
    expect(readTopicDraft(store).seedKeyword).toBe('通用')
    writeTopicDraft(store, '乙', empty)
    expect(store.getItem(topicDraftKey('乙'))).toBeNull()
    expect(readTopicDraft(store, '甲')).toEqual(a)
    expect(store.getItem(LEGACY_TOPIC_SEED)).toBe('旧版全局草稿')
  })

  it('破损数据不可用作来源；重复收藏去重', () => {
    const store = storage()
    for (const value of ['{', '[]', '{"seedKeyword":"测试","favoriteIds":[3]}']) {
      store.setItem(topicDraftKey('甲'), value)
      expect(readTopicDraft(store, '甲')).toEqual(empty)
    }
    writeTopicDraft(store, '甲', { ...a, favoriteIds: ['lunch', 'lunch'] })
    expect(readTopicDraft(store, '甲')).toEqual(a)
  })

  it('同一主题但引用改变、同一引用但主题改变均要求确认；初次带入无需确认', () => {
    expect(replacesTopicDraft(empty, b)).toBe(false)
    expect(replacesTopicDraft(a, a)).toBe(false)
    expect(replacesTopicDraft(a, { ...a, seedKeyword: '其他' })).toBe(true)
    expect(replacesTopicDraft(a, { ...a, favoriteIds: ['train'] })).toBe(true)
    expect(replacesTopicDraft({ ...a, seedKeyword: '' }, b)).toBe(true)
    expect(replacesTopicDraft({ ...a, favoriteIds: [] }, b)).toBe(true)
  })

  it('只以选择后的来源生成预填标题，保留 30 条引用，第 31 条不能静默裁掉', () => {
    const selected = Array.from({ length: 30 }, (_, i) => hot(String(i), `夜班车\n${i}`))
    const draft = topicFromFavorites(selected)
    expect(draft.seedKeyword).toBe('夜班车 0；夜班车 1；夜班车 2')
    expect(draft.favoriteIds).toEqual(selected.map(item => item.id))
    expect(() => topicFromFavorites([...selected, hot('31', '其他')])).toThrow(/30/)
  })

  it('11 个不同主题保持原文并提示，空行与重复行不消耗名额', () => {
    const seeds = Array.from({ length: 11 }, (_, i) => '公交' + i)
    const parsed = topicSeedLines([' 公交0 ', '', ...seeds, ' '].join('\r\n'))
    expect(parsed).toEqual(seeds)
    expect(topicInputError(parsed, 30, 10)).toMatch(/11.*10/)
    expect(topicInputError(parsed.slice(0, 10), 30, 10)).toBe('')
    expect(topicInputError([], 31, 10)).toMatch(/30/)
    expect(topicInputError([], 0, 11)).toMatch(/10/)
    expect(topicInputError(['字'.repeat(4001)], 0, 0)).toMatch(/4000/)
  })

  it('自定义模板使用“选题主题”或第一个实际字段，而不是任一非空备注', () => {
    const fields = [{ name: '备注', sortOrder: 1 }, { name: '事件名', sortOrder: 0 }] as TopicSchemaField[]
    expect(topicTitleField(fields)).toBe('事件名')
    expect(topicTitleField([...fields, { name: '选题主题', sortOrder: 2 } as TopicSchemaField])).toBe('选题主题')
    expect(topicTitleField([])).toBe('选题主题')
  })
})

describe('导出与当前展示共用一个范围', () => {
  const topic = (id: string, account: string, title: string, library = false): Topic => ({
    id, accountIds: [account], fields: { 选题主题: title }, seedKeyword: '主题-' + id, isInLibrary: library,
    relatedHotIds: [], status: 'draft', currentVersionId: id, versionCount: 1, createdAt: '', updatedAt: '', versions: [], references: []
  })
  const all = [topic('1', '甲', '公交'), topic('2', '乙', '公交'), topic('3', '乙', '地铁'), topic('4', '乙', '公交', true)]
  it('同时过滤账号、关键词、选题库，且不能用零条匹配退回全量导出', () => {
    expect(filterTopicList(all, false, true, '乙', ' 公交 ')).toEqual([all[1]])
    expect(filterTopicList(all, true, true, '乙', '公交')).toEqual([all[3]])
    expect(filterTopicList(all, false, false, '乙', '公交')).toEqual(all.slice(0, 2))
    expect(filterTopicList(all, false, true, '乙', '主题-3')).toEqual([all[2]])
    expect(filterTopicList(all, false, true, '乙', '不存在')).toEqual([])
  })
})

describe('账号修改仅在当前账号的当前版本恢复', () => {
  it('换账号、换版本或损坏的数据不会替换已保存字段', () => {
    const store = storage()
    const fields = [{ id: '1', name: '账号名称', value: '新昵称' }]
    store.setItem(accountDraftKey('乙'), JSON.stringify({ baseVersionId: 'v1', fields }))
    expect(readAccountDraft(store, { id: '乙', currentVersionId: 'v1' })).toEqual(fields)
    expect(readAccountDraft(store, { id: '甲', currentVersionId: 'v1' })).toBeUndefined()
    expect(readAccountDraft(store, { id: '乙', currentVersionId: 'v2' })).toBeUndefined()
    store.setItem(accountDraftKey('乙'), '{"baseVersionId":"v1","fields":[null]}')
    expect(readAccountDraft(store, { id: '乙', currentVersionId: 'v1' })).toBeUndefined()
  })
})

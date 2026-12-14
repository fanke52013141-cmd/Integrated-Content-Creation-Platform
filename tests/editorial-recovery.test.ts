import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppDatabase } from '../src/main/database.js'
import { addManualReviewProblem } from '../src/main/services/manual-review-problem.js'
import {
  clearWizardDraft, emptyWizardDraft, readWizardDraft, WIZARD_DRAFT_KEY, writeWizardDraft
} from '../src/shared/account-draft.js'
import { createAccountFields } from '../src/shared/domain.js'
import { manualArticleMarkdown } from '../src/shared/editorial-context.js'
import { ideaAlreadySaved, readTopicDraft, writeTopicDraft } from '../src/shared/topic-composer.js'

function local() {
  const map = new Map<string, string>()
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value) },
    removeItem: (key: string) => { map.delete(key) }
  }
}

let db: AppDatabase
beforeEach(() => { db = new AppDatabase(':memory:') })
afterEach(() => { db.close() })

function newDraft(name = '七问账号') {
  const draft = emptyWizardDraft()
  draft.answers[0].answer = name
  const baseline = { id: crypto.randomUUID(), currentVersionId: crypto.randomUUID(), versionCount: 1, pending: true }
  const input = {
    id: baseline.id, createDraftVersionId: baseline.currentVersionId, status: 'draft' as const, source: 'manual' as const,
    fields: createAccountFields({ 账号名称: name }), wizardAnswers: draft.answers
  }
  return { input, draft: { ...draft, baseline, extraContext: name + '的说明' } }
}

function article(id?: string) {
  return db.saveArticle({ id, materialIds: [], manualOutline: '', status: 'draft', source: 'manual', rawMarkdown: id ? '# 当前版本' : '# 原稿' })
}

describe('定位向导的基线归属与重放', () => {
  it('兼容旧版七问缓存；不从同名账号猜测基线', () => {
    const store = local()
    const { input, draft } = newDraft()
    db.saveAccount(input)
    store.setItem(WIZARD_DRAFT_KEY, JSON.stringify(draft.answers))
    expect(readWizardDraft(store, db.listAccounts())).toEqual({ answers: draft.answers, extraContext: '' })
    store.setItem(WIZARD_DRAFT_KEY, JSON.stringify([null, null, null, null, null, null, null]))
    expect(readWizardDraft(store, db.listAccounts())).toEqual(emptyWizardDraft())
  })

  it('首次建草稿已落库但响应丢失：同一请求重放不增实体或版本，锁定仍是原账号', () => {
    const store = local()
    const { input, draft } = newDraft()
    writeWizardDraft(store, draft)
    expect(readWizardDraft(store, [])).toEqual(draft)
    const pending = db.saveAccount(input)
    expect(pending.currentVersionId).toBe(draft.baseline.currentVersionId)
    expect(readWizardDraft(store, db.listAccounts())).toEqual(draft)
    expect(db.saveAccount(input)).toEqual(pending)
    const { createDraftVersionId, ...rest } = input
    const locked = db.saveAccount({ ...rest, status: 'locked', expectedDraftVersionId: createDraftVersionId })
    expect(locked).toMatchObject({ id: pending.id, isCurrent: true, status: 'locked', versionCount: 2 })
    expect(db.listAccounts()).toHaveLength(1)
    expect(readWizardDraft(store, db.listAccounts())).toEqual(emptyWizardDraft())
    expect(() => db.saveAccount(input)).toThrow('已修改或锁定')
  })

  it('另一窗口已更新或删除时，迟到保存不能覆盖、不能重建', () => {
    const { input } = newDraft()
    const pending = db.saveAccount(input)
    const { createDraftVersionId, ...rest } = input
    db.saveAccount({ ...rest, fields: createAccountFields({ 账号名称: '后来版本' }) })
    const stale = { ...rest, expectedDraftVersionId: createDraftVersionId }
    expect(() => db.saveAccount(stale)).toThrow('定位草稿已修改')
    expect(db.getAccount(pending.id)?.name).toBe('后来版本')
    db.removeAccount(pending.id)
    expect(() => db.saveAccount(stale)).toThrow('定位草稿已修改')
    expect(db.listAccounts()).toHaveLength(0)
  })

  it('两份未完成的向导说明互不覆盖，清理甲不会移除正在编辑的乙', () => {
    const store = local()
    const a = newDraft('甲'), b = newDraft('乙')
    for (const item of [a, b]) {
      writeWizardDraft(store, item.draft)
      db.saveAccount(item.input)
    }
    expect(readWizardDraft(store, db.listAccounts(), a.input.id)).toEqual(a.draft)
    expect(readWizardDraft(store, db.listAccounts(), b.input.id)).toEqual(b.draft)
    clearWizardDraft(store, a.input.id)
    expect(readWizardDraft(store, db.listAccounts())).toEqual(b.draft)
    expect(readWizardDraft(store, db.listAccounts(), a.input.id)).toEqual(emptyWizardDraft())
  })
})

describe('选题账号池与保存防重', () => {
  it('提交瞬间重新确认选题账号及热点仍有效，失效时不写入；历史稿编辑保留原引用', () => {
    const { input } = newDraft()
    const account = db.saveAccount(input)
    const { createDraftVersionId, ...rest } = input
    const { favorite } = db.addHotFavorite({ hotItem: {
      id: 'example', title: '原收藏', desc: '', url: 'https://example.invalid/1', source: 'local',
      sourceTitle: '示例', subtitle: '', updateTime: '2026-07-28T02:00:00.000Z', rank: 1, rawJson: '{}'
    }, tags: [] })
    const payload = {
      seedKeyword: '主题', fields: { 选题主题: '主题' }, accountIds: [account.id], relatedHotIds: [favorite.id],
      source: 'manual' as const, status: 'draft' as const
    }
    const save = () => db.saveTopic(payload, { verifyActiveSources: true })
    expect(save).toThrow('账号已解锁或删除')
    db.saveAccount({ ...rest, status: 'locked', expectedDraftVersionId: createDraftVersionId })
    const saved = save()
    db.setHotFavoriteStatus(favorite.id, 'archived')
    expect(save).toThrow('热点已删除或归档')
    expect(db.listTopics()).toHaveLength(1)
    expect(db.saveTopic({ ...payload, id: saved.id }).relatedHotIds).toEqual([favorite.id])
  })

  it.each([{ accountIds: [] as string[] }, { accountIds: ['乙'] }, { accountIds: ['甲', '乙'] }])('恢复通用、单选、多选与原来源：%j', ({ accountIds }) => {
    const store = local()
    const draft = { seedKeyword: '一个方向', favoriteIds: ['f'], accountIds, count: 2, poolMode: 'exhaustive' as const }
    writeTopicDraft(store, '甲', draft)
    expect(readTopicDraft(store, '甲')).toEqual(draft)
    expect(readTopicDraft(store, '乙')).toEqual({ seedKeyword: '', favoriteIds: [] })
  })

  it('仅拦截本次已确认的同一条；换内容、账号、来源，或删除原记录后均可保存', () => {
    const saved = db.saveTopic({ seedKeyword: '原主题', accountIds: ['乙'], relatedHotIds: ['f'], fields: { 选题主题: '原主题' }, status: 'draft', source: 'manual' })
    const input = { seedKeyword: '  原主题  ', favoriteIds: ['f'], savedIdeaId: saved.id }
    const ids = new Set(['乙'])
    expect(ideaAlreadySaved(input, ids, [saved])).toBe(true)
    expect(ideaAlreadySaved({ ...input, savedIdeaId: undefined }, ids, [saved])).toBe(false)
    expect(ideaAlreadySaved({ ...input, seedKeyword: '新主题' }, ids, [saved])).toBe(false)
    expect(ideaAlreadySaved({ ...input, favoriteIds: [] }, ids, [saved])).toBe(false)
    expect(ideaAlreadySaved(input, new Set(['甲']), [saved])).toBe(false)
    expect(ideaAlreadySaved(input, ids, [])).toBe(false)
  })
})

describe('当前版本的人工评审', () => {
  const problem = { position: '开头', severity: 'medium' as const, issue: '需要补充证据', suggestion: '给出来源' }
  it('保存 V2 后只允许追加到 V2；V1 不再允许添加、修改、批量改采纳', () => {
    const first = article()
    const item = addManualReviewProblem(db, { ...problem, articleId: first.id, articleVersionId: first.currentVersionId })
    const [task] = db.listReviewTasks(first.id)
    expect(task.status).toBe('completed')
    db.updateReviewProblem({ ...item, adopted: false })
    db.setReviewTaskProblemsAdopted(task.id, true)
    const previous = db.getReviewTask(task.id)
    const next = article(first.id)
    expect(() => db.updateReviewProblem({ ...item, adopted: false })).toThrow('历史意见只读')
    expect(() => db.setReviewTaskProblemsAdopted(task.id, false)).toThrow('历史意见只读')
    expect(() => addManualReviewProblem(db, { ...problem, taskId: task.id })).toThrow('文章版本已变化')
    expect(() => addManualReviewProblem(db, { ...problem, articleId: first.id, articleVersionId: first.currentVersionId })).toThrow('文章版本已变化')
    addManualReviewProblem(db, { ...problem, articleId: first.id, articleVersionId: next.currentVersionId })
    expect(db.getReviewTask(task.id)).toEqual(previous)
    expect(db.listReviewTasks(first.id).map(t => t.articleVersionNumber).sort()).toEqual([1, 2])
  })
  it('跨稿件拒绝；事务中写入意见失败不留空任务', () => {
    const a = article(), b = article()
    const target = { articleId: a.id, articleVersionId: a.currentVersionId }
    const insert = vi.spyOn(db, 'addReviewOpinion').mockImplementationOnce(() => { throw new Error('模拟写入失败') })
    expect(() => addManualReviewProblem(db, { ...target, ...problem })).toThrow('模拟写入失败')
    insert.mockRestore()
    expect(db.listReviewTasks()).toEqual([])
    addManualReviewProblem(db, { ...target, ...problem })
    const [task] = db.listReviewTasks()
    expect(() => addManualReviewProblem(db, { ...problem, taskId: task.id, articleId: b.id, articleVersionId: b.currentVersionId })).toThrow('文章版本已变化')
    expect(db.listReviewTasks()).toEqual([task])
  })
})

it('未配置模型时按框架手写：保留正文结构、补充提纲，标题不重复', () => {
  const fw = db.saveManualFramework({
    materialIds: [], manualTopic: '主题', status: 'locked',
    sections: [{ name: '标题', content: '标题示例' }, { name: '开头', content: '第一段' }]
  })
  expect(manualArticleMarkdown(fw, ' 提纲 ')).toBe('# 标题示例\n\n## 开头\n\n第一段\n\n## 补充提纲\n\n提纲')
  expect(manualArticleMarkdown(undefined, '手写提纲')).toBe('手写提纲')
  expect(manualArticleMarkdown(undefined, '')).toBe('# 未命名文章')
})

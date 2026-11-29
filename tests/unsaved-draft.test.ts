import { describe, expect, it } from 'vitest'
import { AppDatabase } from '../src/main/database.js'
import { UnsavedDraftError } from '../src/main/repositories/workflow-repository.js'

describe('UnsavedDraftError', () => {
  it('throws a distinguishable error with unchanged message and articleId when a draft diverges', () => {
    const db = new AppDatabase(':memory:')
    try {
      const article = db.saveArticle({ materialIds: [], manualOutline: '', status: 'draft', source: 'manual', rawMarkdown: '# 原稿\n\n正文' })
      db.workflow.saveDraft({ articleId: article.id, baseVersionId: article.currentVersionId, content: '# 原稿\n\n改了但没保存' })
      expect(() => db.workflow.assertSaved(article.id)).toThrow(UnsavedDraftError)
      try {
        db.workflow.assertSaved(article.id)
      } catch (e) {
        expect(e).toBeInstanceOf(UnsavedDraftError)
        expect((e as UnsavedDraftError).message).toBe('正文还有本地暂存修改，请保存为版本后继续')
        expect((e as UnsavedDraftError).articleId).toBe(article.id)
      }
    } finally { db.close() }
  })

  it('does not throw when the draft matches the saved version', () => {
    const db = new AppDatabase(':memory:')
    try {
      const article = db.saveArticle({ materialIds: [], manualOutline: '', status: 'draft', source: 'manual', rawMarkdown: '# 原稿\n\n正文' })
      db.workflow.saveDraft({ articleId: article.id, baseVersionId: article.currentVersionId, content: '# 原稿\n\n正文' })
      expect(() => db.workflow.assertSaved(article.id)).not.toThrow()
    } finally { db.close() }
  })
})
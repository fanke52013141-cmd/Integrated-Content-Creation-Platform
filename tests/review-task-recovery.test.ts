import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AppDatabase } from '../src/main/database.js'

describe('Req 16: recover stale running tasks on restart', () => {
  it('marks interrupted model reviews as failed, keeps manual reviews open, and still interrupts generation tasks', () => {
    const dir = mkdtempSync(join(tmpdir(), 'moliu-recovery-'))
    const file = join(dir, 'moliu.db')
    try {
      const first = new AppDatabase(file)
      const article = first.saveArticle({ materialIds: [], manualOutline: '', status: 'draft', source: 'manual', rawMarkdown: '# 标题\n\n正文' })
      const modelReview = first.createReviewTask({ articleId: article.id, articleVersionId: article.currentVersionId, articleVersionNumber: 1, roleIds: ['role-a'] })
      const manualReview = first.createReviewTask({ articleId: article.id, articleVersionId: article.currentVersionId, articleVersionNumber: 1, roleIds: [] })
      first.beginGenerationTask({ id: 'task-running', domain: 'articles', label: '文章生成' })
      expect(first.getReviewTask(modelReview.id)?.status).toBe('running')
      first.close()

      const reopened = new AppDatabase(file)
      try {
        const recovered = reopened.getReviewTask(modelReview.id)
        expect(recovered?.status).toBe('failed')
        expect(recovered?.failures[0]?.message).toBe('应用重启中断，可重新发起评审')
        expect(reopened.getReviewTask(manualReview.id)?.status).toBe('running')
        expect(reopened.listGenerationTasks().find((task) => task.id === 'task-running')?.status).toBe('interrupted')
      } finally { reopened.close() }
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
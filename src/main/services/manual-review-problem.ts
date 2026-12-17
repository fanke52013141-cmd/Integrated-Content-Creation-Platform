import { z } from 'zod'
import type { AppDatabase } from '../database.js'
import type { AddManualReviewProblemInput, ReviewProblem } from '../../shared/contracts.js'

const manualReviewProblem = z.object({
  taskId: z.string().uuid().optional(),
  articleId: z.string().uuid().optional(),
  articleVersionId: z.string().uuid().optional(),
  position: z.string().trim().min(1).max(200),
  anchor: z.string().trim().min(1).max(500).optional(),
  severity: z.enum(['high', 'medium', 'low']),
  issue: z.string().trim().min(1).max(5000),
  suggestion: z.string().trim().min(1).max(5000)
})

/** 打开弹窗不写库。确认时核对打开弹窗时的正文版本，建任务、加意见及完成状态一起提交。 */
export function addManualReviewProblem(database: AppDatabase, raw: AddManualReviewProblemInput): ReviewProblem {
  const { taskId, articleId, articleVersionId, ...problem } = manualReviewProblem.parse(raw)
  if (Boolean(articleId) !== Boolean(articleVersionId) || (!taskId && !articleId)) {
    throw new Error('请选择要评审的文章版本')
  }
  return database.atomic(() => {
    // 旧调用仅传 taskId 时仍从任务反查归属，不能向历史版本补写问题。
    const existing = taskId ? database.getReviewTask(taskId) : undefined
    if (taskId && !existing) throw new Error('原评审任务已删除，请重新选择')
    const owner = articleId ?? existing?.articleId
    if (!owner) throw new Error('请选择要评审的文章')
    const article = database.getArticle(owner)
    if (!article) throw new Error('文章不存在，请重新选择')
    if ((articleVersionId && articleVersionId !== article.currentVersionId) ||
        (existing && (existing.articleId !== article.id || existing.articleVersionId !== article.currentVersionId))) {
      throw new Error('文章版本已变化，请重新打开当前版本的评审后再添加问题')
    }
    if (existing && (existing.status === 'applied' || existing.status === 'failed' ||
      (existing.status === 'running' && existing.roleIds.length))) {
      throw new Error('该评审当前不可追加问题，请从页面顶部重新添加')
    }
    database.workflow.assertSaved(article.id)
    if (problem.anchor && !article.rawMarkdown.includes(problem.anchor)) throw new Error('原文摘录与当前文章不符，请粘贴准确片段或留空')
    const task = existing ?? database.createReviewTask({
      articleId: article.id, articleVersionId: article.currentVersionId,
      articleVersionNumber: article.versionCount, roleIds: []
    })
    const created = database.addReviewOpinion({
      taskId: task.id, dimensions: [], overallSuggestion: '', rawXml: '', extractionMatched: true,
      problems: [{ ...problem, adopted: true, isManual: true }]
    })
    if (task.status === 'running' && !task.roleIds.length) database.finishReviewTask(task.id, 'completed', [])
    return created.problems[0]
  })
}

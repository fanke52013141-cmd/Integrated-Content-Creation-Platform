import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import type { Article, ReviewTask } from '../../../shared/contracts'
import { reviewAnchorLocation, selectedReviewProblems } from '../../../shared/review-revision'
import { errorMessage } from '../lib'

/** The editor remains the owner of the source draft. Notes are never pasted into it. */
export function ReviewRevisionNotes({ article, taskId, draft, loading, onLocate, onClose }: {
  article: Article; taskId: string; draft: string; loading: boolean
  onLocate(anchor: string): void; onClose(): void
}): React.JSX.Element {
  const [task, setTask] = useState<ReviewTask>()
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    setTask(undefined)
    setError('')
    void window.moliu.reviews.listTasks(article.id).then(tasks => {
      if (!active) return
      const target = tasks.find(item => item.id === taskId && item.articleId === article.id)
      if (target) setTask(target)
      else setError('没有找到该篇文章的评审记录，请返回评审页重新选择。')
    }).catch(reason => { if (active) setError(errorMessage(reason)) })
    return () => { active = false }
  }, [article.id, taskId])
  const stale = task?.articleVersionId !== article.currentVersionId
  const selected = task ? selectedReviewProblems(task) : []
  const visible = selected.length ? selected : task?.opinions.flatMap(opinion => opinion.problems) ?? []
  return <section className="review-revision-notes" aria-label="对照评审意见">
    <header>
      <h4 className="article-rail-title rail-h">对照评审意见</h4>
      <button type="button" className="icon-button" aria-label="关闭评审意见，返回改稿工具" onClick={onClose}><X size={16}/></button>
    </header>
    {error ? <p className="inline-alert" role="alert">{error}</p> : !task ? <p role="status">读取意见中…</p> : <>
      <p className="micro-copy">评审 V{task.articleVersionNumber} · {selected.length ? '已选' : '全部'} {visible.length} 条</p>
      {stale && <p role="status" className="inline-alert">正文已更新到 V{article.versionCount}，旧版意见仅供参考。</p>}
      {visible.length ? visible.map(problem => {
        const location = reviewAnchorLocation(problem.anchor, article.rawMarkdown, draft, stale)
        return <section key={problem.id} className="review-note">
          <small>{problem.position || '全文'} · {{ high: '高', medium: '中', low: '低' }[problem.severity]}严重度</small>
          <strong>{problem.issue}</strong>
          {problem.anchor && <blockquote>{problem.anchor}</blockquote>}
          <p>{problem.suggestion}</p>
          {problem.reviewKind === 'fact' && <small>{problem.evidence?.status === 'source-matched' ? '请核查素材依据' : '事实待核查'}</small>}
          {location.reason ? <small>{location.reason}</small> :
            <button className="text-button" disabled={loading} onClick={() => onLocate(problem.anchor!)}>定位原文</button>}
        </section>
      }) : <p className="micro-copy">未列出具体问题，可直接手动编辑正文。</p>}
    </>}
  </section>
}

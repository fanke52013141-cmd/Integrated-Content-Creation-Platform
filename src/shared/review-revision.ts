import type { Article, ReviewTask } from './contracts.js'

/** A candidate retains the version used to create it even after manual edits. */
export function candidateBaselineIssue(original: Article, candidate: Article): string {
  const origin = candidate.references.find(ref => ref.sourceType === 'article' && ref.sourceId === original.id)
  if (original.id === candidate.id || !origin) return '该候选不属于原文章'
  if (origin.sourceVersionId !== original.currentVersionId) {
    const version = original.versions.find(item => item.id === origin.sourceVersionId)
    return `备选稿基于${version ? '第 ' + version.versionNumber + ' 版' : '旧版原文'}，原文已更新到第 ${original.versionCount} 版。可参考差异，请按新版重新评审或改稿。`
  }
  return ''
}

export function selectedReviewProblems(task: ReviewTask) {
  return task.opinions.flatMap(opinion => opinion.problems.filter(problem => problem.adopted))
}

/** Require an exact, unique match both before and after editing. Never guess by section number. */
export function reviewAnchorLocation(anchor: string | undefined, source: string, draft: string, stale: boolean) {
  if (stale) return { reason: '旧版意见，仅供参考' }
  if (!anchor?.trim()) return { reason: '未提供可定位的原文' }
  const start = draft.indexOf(anchor)
  const originalIndex = source.indexOf(anchor)
  if (start < 0 || originalIndex < 0) return { reason: '原文已变化，仅供参考' }
  if (draft.indexOf(anchor, start + 1) !== -1 || source.indexOf(anchor, originalIndex + 1) !== -1)
    return { reason: '原文出现多次，需手动核对' }
  return { start, end: start + anchor.length }
}

import type { GenerationTask, ReviewTask } from '../../shared/contracts.js'

export function generationOutcome(result: unknown, aborted: boolean): { status: GenerationTask['status']; detail: string; resultIds: string[]; articleId?: string } {
  const value = result && typeof result === 'object' ? result as Record<string, unknown> : {}
  const failures = Array.isArray(value.failed) ? value.failed as Array<{ message?: string }> : []
  const review = value.task as Partial<ReviewTask> | undefined
  // 机器体检和人工意见不是模型产出，不能把所有角色失败显示成「部分完成」。
  const freshRoles = Array.isArray(value.producedRoleIds) ? new Set(value.producedRoleIds) : undefined
  const modelOpinions = review?.opinions?.filter(op =>
    op.roleId && review.roleIds?.includes(op.roleId) && (!freshRoles || freshRoles.has(op.roleId)))
  const outputs = Array.isArray(value.articles) ? value.articles : Array.isArray(value.frameworks) ? value.frameworks : Array.isArray(value.topics) ? value.topics : modelOpinions ? modelOpinions : value.id ? [value] : []
  const resultIds = outputs.flatMap(item => item && typeof item === 'object' && typeof (item as { id?: string }).id === 'string' ? [(item as { id: string }).id] : [])
  const task = value.task as { articleId?: string } | undefined
  const articleId = Array.isArray(value.articles) ? (value.articles[0] as { id?: string } | undefined)?.id : task?.articleId ?? (typeof value.articleId === 'string' ? value.articleId : undefined)
  if (aborted) return { status: 'cancelled', detail: outputs.length ? `已取消，保留 ${outputs.length} 项已完成结果` : '已取消本次生成', resultIds, articleId }
  if (modelOpinions && review?.roleIds?.length) {
    if (review.status === 'failed' || !modelOpinions.length) return { status: 'failed', detail: failures[0]?.message || '全部评审角色失败', resultIds, articleId }
    if (review.status === 'partial' || failures.length) return { status: 'partial', detail: failures[0]?.message || '评审未覆盖全文', resultIds, articleId }
  }
  if (value.semanticOnly === true && Array.isArray(value.warnings) && value.warnings.length) {
    return { status: value.extractionMatched ? 'partial' : 'failed', detail: value.warnings.join(' '), resultIds, articleId }
  }
  if (Array.isArray(value.assessments) && Array.isArray(value.unassessed)) {
    const done = value.assessments.length, pending = value.unassessed.length
    return {
      status: pending ? (done ? 'partial' : 'failed') : 'succeeded',
      detail: `完成 ${done} 条热点筛选${pending ? `，${pending} 条待人工核对或补评` : ''}`,
      resultIds
    }
  }
  if ('plan' in value && value.extractionMatched === false) return { status: 'failed', detail: '模型未输出约定的排版方案', resultIds, articleId }
  if (failures.length) return { status: outputs.length ? 'partial' : 'failed', detail: outputs.length ? `完成 ${outputs.length} 项，${failures.length} 项失败` : failures[0]?.message || '全部生成失败', resultIds, articleId }
  return { status: 'succeeded', detail: outputs.length ? `完成 ${outputs.length} 项` : '', resultIds, articleId }
}

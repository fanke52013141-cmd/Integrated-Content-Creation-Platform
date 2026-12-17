import type { Article } from './contracts.js'
import type { VisualPlan } from './visual-studio.js'

export interface VisualApplication {
  articleId: string
  planId: string
  planRevision: number
  versionId: string
}

/** 配图回执只属于这一稿和这一版方案。加载中、应用前的旧稿都不能放行。 */
export function currentVisualApplication<T extends VisualApplication>(
  receipt: T | null,
  articleId: string,
  article: Pick<Article, 'id' | 'currentVersionId'> | null,
  plan: Pick<VisualPlan, 'id' | 'articleId' | 'revision'> | null | undefined
): T | null {
  if (!receipt || !articleId || !article || !plan) return null
  return receipt.articleId === articleId && article.id === articleId && plan.articleId === articleId
    && receipt.planId === plan.id && receipt.planRevision === plan.revision
    && receipt.versionId === article.currentVersionId ? receipt : null
}

import { describe, expect, it } from 'vitest'
import { currentVisualApplication } from '../src/shared/visual-application.js'

describe('配图应用回执', () => {
  const article = { id: 'article-A', currentVersionId: 'v2' }
  const plan = { id: 'plan-A', articleId: article.id, revision: 4 }
  const receipt = { articleId: article.id, planId: plan.id, planRevision: 4, versionId: 'v2' }

  it('只在同一文章、同一方案、同一保存版本展示预览与撤销入口', () => {
    expect(currentVisualApplication(receipt, article.id, article, plan)).toBe(receipt)
    expect(currentVisualApplication(null, article.id, article, plan)).toBeNull()
    expect(currentVisualApplication(receipt, article.id, null, plan)).toBeNull()
    expect(currentVisualApplication(receipt, article.id, article, null)).toBeNull()
  })

  it('切换文章时即使旧文章或旧方案还没有卸载也不显示旧回执', () => {
    expect(currentVisualApplication(receipt, 'article-B', article, plan)).toBeNull()
    expect(currentVisualApplication(receipt, article.id, { ...article, id: 'article-B' }, plan)).toBeNull()
    expect(currentVisualApplication(receipt, article.id, article, { ...plan, articleId: 'article-B' })).toBeNull()
  })

  it('切换方案、修改同一方案、回到应用前版本或出现新版本都失效', () => {
    expect(currentVisualApplication(receipt, article.id, article, { ...plan, id: 'plan-B' })).toBeNull()
    expect(currentVisualApplication(receipt, article.id, article, { ...plan, revision: 5 })).toBeNull()
    for (const currentVersionId of ['v1', 'v3']) {
      expect(currentVisualApplication(receipt, article.id, { ...article, currentVersionId }, plan)).toBeNull()
    }
  })
})

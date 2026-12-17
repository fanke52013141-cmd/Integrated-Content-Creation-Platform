import type { AccountLayoutTemplate, Article, ArticleLayout, CreateArticleLayoutInput, LayoutPlan } from './contracts.js'
import { styleForReflow } from './layout-config.js'

type Source = Pick<Article, 'id' | 'currentVersionId'>
type Presentation = Pick<AccountLayoutTemplate, 'themeId' | 'styleConfig' | 'customCss'>

/** 仅保留样式。旧版本段落标记、插图位置、导读等不得跨正文版本迁移。 */
export function snapshotPresentation(layout: ArticleLayout): Presentation {
  return {
    themeId: layout.themeId ?? layout.layoutConfigSnapshot?.themeId ?? 'editorial',
    customCss: layout.layoutConfigSnapshot?.customCss ?? '',
    styleConfig: styleForReflow(layout.layoutConfigSnapshot?.styleConfig, layout.renderEngineVersion, 'wechat')
  }
}

export function previewRequest(source: Source, style?: Presentation, plan?: LayoutPlan): CreateArticleLayoutInput {
  if (plan?.annotations && plan.annotations.articleVersionId !== source.currentVersionId) {
    throw new Error('段落建议来自旧版本，请重新生成')
  }
  return {
    articleId: source.id, expectedArticleVersionId: source.currentVersionId, platform: 'wechat',
    // 留空时由主进程继承账号或系统默认；显式切换则必须清空旧 CSS。
    ...(style ? { themeId: style.themeId, styleConfig: style.styleConfig, customCss: style.customCss ?? '' } : {}),
    ...(plan ? { plan } : {})
  }
}

/** 仅处理「按文章预览」。显式指定稿号的入口始终由 resolvePublishLayout 严格校验。 */
export function planAutomaticPreview(source: Source, layouts: readonly ArticleLayout[], chosen?: string, collectionTemplate?: Presentation) {
  const candidates = layouts.filter(item => item.platform === 'wechat' && item.articleId === source.id)
  const preferred = candidates.find(item => item.id === chosen)
  const current = (preferred?.articleVersionId === source.currentVersionId ? preferred : undefined)
    ?? candidates.find(item => item.articleVersionId === source.currentVersionId)
  if (current) return { layout: current } as const
  const previous = preferred ?? candidates[0]
  const style = previous ? snapshotPresentation(previous) : collectionTemplate
  return { request: previewRequest(source, style) } as const
}

/** 微信自带发布标题。只有排版稿明确包含正文 H1 且实际存在时，才允许在预览中合并同名标题。 */
export function previewHeadlines(layout: ArticleLayout | undefined, publishTitle: string) {
  if (!layout || layout.platform !== 'wechat' || !layout.layoutConfigSnapshot?.styleConfig?.showTitleInBody ||
      !/<h1(?:\s|>)/i.test(layout.html)) return 'external-only'
  return (publishTitle.trim() || layout.title.trim()) === layout.title.trim() ? 'same' : 'different'
}

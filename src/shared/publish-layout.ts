import type { ArticleLayout, LayoutThemeInfo } from './contracts.js'

type LayoutIdentity = Pick<ArticleLayout, 'id' | 'articleId' | 'articleVersionId'>

export function publishLayoutParams(layout: LayoutIdentity) {
  return { articleId: layout.articleId, layoutId: layout.id, articleVersionId: layout.articleVersionId }
}

export type PublishLayoutTarget = ReturnType<typeof publishLayoutParams>

/**
 * 排版稿是不可变快照，同一正文版本也可有多份。只有旧入口（无指定稿件）
 * 可按创建时间倒序取首份；显式目标不存在或不匹配时绝不自动换稿。
 */
export function resolvePublishLayout<T extends LayoutIdentity & Pick<ArticleLayout, 'platform'>>(
  layouts: readonly T[],
  { articleId, layoutId, articleVersionId }: Partial<PublishLayoutTarget>
): { layout?: T; error?: string } {
  if (layoutId === undefined && articleVersionId === undefined) {
    return { layout: layouts.find(item => item.platform === 'wechat' && (articleId === undefined || item.articleId === articleId)) }
  }
  const layout = layouts.find(item => item.id === layoutId)
  if (!layout) return { error: '指定的排版稿不存在或已删除，请重新选择。' }
  if (layout.platform !== 'wechat') return { error: '指定的排版稿不是公众号稿，请重新选择。' }
  if (articleId !== undefined && layout.articleId !== articleId) return { error: '指定的排版稿不属于当前文章，请重新选择。' }
  if (articleVersionId !== undefined && layout.articleVersionId !== articleVersionId) return { error: '指定的排版稿与来源正文版本不符，请重新选择。' }
  return { layout }
}

/** 短稿号只负责帮助辨认（同主题、同一秒也可能有多份），选择和交付始终使用完整 ID。 */
export function layoutIdentityLabel(
  layout: Pick<ArticleLayout, 'id' | 'themeId' | 'layoutConfigSnapshot'>,
  themes: readonly Pick<LayoutThemeInfo, 'id' | 'name'>[]
): string {
  const themeId = layout.themeId ?? layout.layoutConfigSnapshot?.themeId
  const theme = themes.find(item => item.id === themeId)?.name ?? (themeId === 'custom' ? '自定义' : themeId || '默认版式')
  return `${theme} · #${layout.id.slice(0, 8).toUpperCase()}`
}

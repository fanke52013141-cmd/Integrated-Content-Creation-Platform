import type { PushWechatDraftInput } from './contracts.js'

const text = (value?: string) => value?.trim() ?? ''
const cover = (input: PushWechatDraftInput) => input.coverAssetId
  ? 'asset:' + input.coverAssetId
  : 'media:' + text(input.thumbMediaId)

/** 只比较实际交付字段，而不是表单的空值、来源标记或缓存的 media_id。版本另按正文核对。 */
export function deliveryMismatch(snapshot: PushWechatDraftInput, expected: PushWechatDraftInput, layoutTitle: string): string | undefined {
  if (snapshot.articleId !== expected.articleId) return '文章已变化，请重新选择交付预览'
  if (snapshot.layoutId !== expected.layoutId) return '排版稿已变化，请核对当前模板并重新推送'
  if (!snapshot.appId || snapshot.appId !== expected.appId) return '目标公众号已变化，请重新确认交付预览'
  const title = (input: PushWechatDraftInput) => text(input.publishTitle) || layoutTitle.trim()
  if (title(snapshot) !== title(expected)) return '发布标题已变化，请确认后重新推送'
  if (text(snapshot.digest) !== text(expected.digest)) return '摘要已变化，请确认后重新推送'
  if (cover(snapshot) !== cover(expected)) return '封面已变化，请确认后重新推送'
  if (text(snapshot.author) !== text(expected.author)) return '作者已变化，请确认后重新推送'
  if (text(snapshot.contentSourceUrl) !== text(expected.contentSourceUrl)) return '原文链接已变化，请确认后重新推送'
  return undefined
}

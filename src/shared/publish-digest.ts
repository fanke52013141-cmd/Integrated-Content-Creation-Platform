import type { Article, PublishFormDraft, PushWechatDraftInput } from './contracts.js'

type SourceArticle = Pick<Article, 'rawMarkdown' | 'currentVersionId' | 'versionCount'>
type DigestFields = Pick<PublishFormDraft, 'digest' | 'digestSource' | 'digestVersionId'>

/** A fallback is a view of the current body, not a user-authored field. Never use the title or an image as the summary. */
export function automaticDigest(markdown: string): string {
  const lines = markdown.replace(/^```[\s\S]*?^```.*$/gm, '').split('\n')
    .map(line => line.trim()).filter(line => line && !/^(?:#+\s|!\[|<img\b|---+$)/i.test(line))
    .map(line => line.replace(/^>\s*/, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\*\*|__|`/g, '').trim())
  return (lines.find(line => line.length > 10) ?? lines[0] ?? '').slice(0, 120)
}

export function currentDigest(article: SourceArticle, saved?: DigestFields | null): DigestFields {
  const digest = automaticDigest(article.rawMarkdown)
  if (!saved || saved.digestSource === 'auto' || (!saved.digestSource && (!saved.digest.trim() || saved.digest === digest))) {
    return { digest, digestSource: 'auto', digestVersionId: article.currentVersionId }
  }
  // Legacy drafts do not reliably identify who wrote the summary. Keep their text, and
  // if there is more than one possible article version, require an explicit decision.
  return {
    digest: saved.digest, digestSource: 'manual',
    digestVersionId: saved.digestVersionId || (article.versionCount === 1 ? article.currentVersionId : undefined)
  }
}

export function digestNeedsReview(article: SourceArticle, input: Pick<PushWechatDraftInput, 'digest' | 'digestSource' | 'digestVersionId'>): boolean {
  if (!input.digest?.trim() && input.digestSource !== 'auto') return false
  if (input.digestSource === 'auto' && (input.digest?.trim() ?? '') !== automaticDigest(article.rawMarkdown).trim()) return true
  return Boolean(input.digestSource || input.digestVersionId) && input.digestVersionId !== article.currentVersionId
}

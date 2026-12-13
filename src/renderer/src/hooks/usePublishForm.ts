import { useEffect, useRef, useState } from 'react'
import type { Article, PublishFormDraft } from '../../../shared/contracts'
import { currentDigest, digestNeedsReview } from '../../../shared/publish-digest'
import { errorMessage } from '../lib'

function initialForm(article: Article | undefined, appId: string, layoutId: string, author: string): PublishFormDraft {
  return { articleId: article?.id ?? '', appId, layoutId, publishTitle: '', author, ...(article ? currentDigest(article) : { digest: '' }), coverAssetId: '', thumbMediaId: '', contentSourceUrl: '' }
}

export function usePublishForm(article: Article | undefined, appId: string, layoutId: string, defaultAuthor: string, reloadKey = 0) {
  const [stored, setStored] = useState<PublishFormDraft | null>(null)
  const [loadedId, setLoadedId] = useState('')
  const [error, setError] = useState('')
  const pending = useRef(Promise.resolve())
  const saveError = useRef('')
  const key = article ? [article.id, article.currentVersionId, layoutId, appId, reloadKey].join(':') : ''
  const active = useRef(key)
  active.current = key
  const loaded = Boolean(key && loadedId === key)
  const form = loaded && stored ? stored : initialForm(article, appId, layoutId, defaultAuthor)
  const latest = useRef(form)
  latest.current = form

  useEffect(() => {
    let alive = true
    setError('')
    setLoadedId('')
    if (!article) { setStored(null); return }
    const id = article.id
    void pending.current.then(() => window.moliu.publishing.getForm(id)).then(saved => {
      if (!alive) return
      saveError.current = ''
      // Before a channel is configured an article may already have an adopted cover or a custom summary.
      setStored(saved && (!saved.appId || saved.appId === appId)
        ? { ...saved, ...currentDigest(article, saved), appId, layoutId, thumbMediaId: saved.appId === appId ? saved.thumbMediaId : '' }
        : initialForm(article, appId, layoutId, defaultAuthor))
      setLoadedId(key)
    }).catch(reason => { if (alive) setError(errorMessage(reason)) })
    return () => { alive = false }
  }, [key])

  const update = (patch: Partial<PublishFormDraft>): boolean => {
    if (!article || !loaded || active.current !== key) return false
    const digestVersion = patch.digest === undefined ? {} : {
      digestSource: patch.digestSource ?? 'manual' as const, digestVersionId: article.currentVersionId
    }
    const next = { ...latest.current, ...patch, ...digestVersion, articleId: article.id, appId, layoutId }
    latest.current = next
    setStored(next); setError('')
    pending.current = pending.current.then(async () => {
      await window.moliu.publishing.saveForm(next)
      if (active.current === key) { saveError.current = ''; setError('') }
    }).catch(reason => {
      if (active.current === key) {
        saveError.current = '发布信息暂存失败：' + errorMessage(reason)
        setError(saveError.current)
      }
    })
    return true
  }
  const flushForm = async (): Promise<void> => {
    await pending.current
    if (!loaded || active.current !== key) throw new Error('文章、排版稿或公众号已变化，请重新确认交付预览')
    if (saveError.current) throw new Error(saveError.current)
  }
  return { form, loaded, error, update, flushForm, reviewDigest: Boolean(article && loaded && digestNeedsReview(article, form)) }
}

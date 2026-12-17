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
    const titleVersion = patch.publishTitle === undefined ? {} : {
      publishTitleVersionId: patch.publishTitle.trim() ? article.currentVersionId : undefined
    }
    const next = { ...latest.current, ...patch, ...titleVersion, ...digestVersion, articleId: article.id, appId, layoutId }
    latest.current = next
    setStored(next)
    // 允许完整粘贴，留在编辑框中精简；超长值不交给 IPC，也不静默截断。
    if ((next.publishTitle?.trim().length ?? 0) > 32 || next.digest.length > 120) {
      saveError.current = next.digest.length > 120 ? '摘要超过 120 字，精简后才能保存' : '标题超长，精简后才能保存'
      setError(saveError.current)
      return true
    }
    setError('')
    pending.current = pending.current.then(async () => {
      await window.moliu.publishing.saveForm(next)
      if (active.current === key && latest.current === next) { saveError.current = ''; setError('') }
    }).catch(reason => {
      if (active.current === key && latest.current === next) {
        saveError.current = '发布信息暂存失败：' + errorMessage(reason)
        setError(saveError.current)
      }
    })
    return true
  }
  const flushForm = async (persistSnapshot = false): Promise<void> => {
    await pending.current
    if (!loaded || active.current !== key) throw new Error('文章、排版稿或公众号已变化，请重新确认交付预览')
    if (saveError.current) throw new Error(saveError.current)
    // 仅换模板、账号或默认摘要时没有 input 事件，也要保存即将交付的完整字段。
    if (persistSnapshot) {
      if (form !== latest.current) throw new Error('交付资料已变化，请重新确认')
      await window.moliu.publishing.saveForm(form)
      if (active.current !== key || form !== latest.current) throw new Error('交付资料已变化，请重新确认')
    }
  }
  const reviewTitle = Boolean(article && loaded && form.publishTitle?.trim() && (
    form.publishTitleVersionId ? form.publishTitleVersionId !== article.currentVersionId : article.versionCount > 1
  ))
  return { form, loaded, error, update, flushForm, reviewTitle, reviewDigest: Boolean(article && loaded && digestNeedsReview(article, form)) }
}

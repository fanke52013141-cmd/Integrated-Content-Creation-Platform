import { useEffect, useRef, useState } from 'react'
import type { AccountLayoutTemplate, AccountLayoutVersion, Article, ArticleLayout, LayoutPlan } from '../../../shared/contracts'
import { planAutomaticPreview, previewRequest, snapshotPresentation } from '../../../shared/preview-layout'
import type { TemplateSettings } from '../components/layout/LayoutTemplatePicker'
import { errorMessage } from '../lib'

type Props = {
  article?: Article
  layouts?: ArticleLayout[]
  selected?: ArticleLayout
  automatic: boolean
  enabled: boolean
  onSnapshot(layout: ArticleLayout): void
}
type Branding = { id: string; active: AccountLayoutVersion | null; templates: AccountLayoutTemplate[]; collection?: AccountLayoutTemplate }

async function readBranding(article: Article): Promise<Branding> {
  if (!article.accountId) return { id: article.id, active: null, templates: [] }
  const [active, templates, choices] = await Promise.all([
    window.moliu.layouts.getAccountDefault(article.accountId, 'wechat'),
    window.moliu.layouts.listAccountTemplates(article.accountId),
    window.moliu.layouts.listCollections(article.id)
  ])
  const collection = choices.collections.find(item => item.id === choices.selectedId)
  const template = templates.find(item => item.id === collection?.templateId)
  return { id: article.id, active, templates, collection: template }
}

// 只跟踪本篇的明确选择，不能借切稿动作覆盖别的文章或另一个公众号的发布资料。
function selectionKey(id: string): string { return 'moliu:wechat-preview:' + id }
function selection(id: string): string {
  try { return localStorage.getItem(selectionKey(id)) ?? '' } catch { return '' }
}
export function rememberPreview(layout: ArticleLayout): void {
  try { localStorage.setItem(selectionKey(layout.articleId), layout.id) } catch { /* 退回按时间排序 */ }
}

export function usePublishingLayout({ article, layouts, selected, automatic, enabled, onSnapshot }: Props) {
  const [branding, setBranding] = useState<Branding>()
  const [brandError, setBrandError] = useState('')
  const [failure, setFailure] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [changing, setChanging] = useState(false)
  const flight = useRef<{ key: string; promise: Promise<ArticleLayout> } | undefined>(undefined)
  const route = useRef('')
  const snapshot = useRef(onSnapshot)
  snapshot.current = onSnapshot
  const sourceKey = [article?.id, article?.currentVersionId, selected?.id, enabled].join(':')
  route.current = sourceKey
  useEffect(() => { route.current = sourceKey; return () => { route.current = '' } }, [sourceKey])
  useEffect(() => {
    let active = true
    setBranding(undefined); setBrandError('')
    if (article) void readBranding(article).then(result => { if (active) setBranding(result) }).catch(reason => {
      if (!active) return
      setBrandError('部分模板暂不可用：' + errorMessage(reason))
      setBranding({ id: article.id, active: null, templates: [] })
    })
    return () => { active = false }
  }, [article?.id, article?.accountId, attempt])

  const brand = branding?.id === article?.id ? branding : undefined
  useEffect(() => {
    let active = true
    setFailure('')
    if (!article || !layouts || !automatic || !enabled || !brand) return
    const plan = planAutomaticPreview(article, layouts, selection(article.id), brand.collection)
    if (plan.layout) {
      snapshot.current(plan.layout)
      return
    }
    const key = JSON.stringify([plan.request, attempt])
    // StrictMode 重放、刷新列表以及重复渲染不得为同一次预览创建两条快照。
    if (flight.current?.key !== key) {
      flight.current = { key, promise: window.moliu.layouts.create(plan.request) }
    }
    void flight.current.promise.then(layout => {
      if (!active) return
      if (!layout.id || layout.articleVersionId !== article.currentVersionId || layout.articleId !== article.id || layout.platform !== 'wechat') {
        throw new Error('排版结果与当前正文不符，请刷新文章')
      }
      snapshot.current(layout)
    }).catch(reason => { if (active) setFailure(errorMessage(reason)) })
    return () => { active = false }
  }, [article, layouts, automatic, enabled, brand, attempt])

  const replaceLayout = async (style: TemplateSettings, plan?: LayoutPlan) => {
    if (!article || !selected || changing || !enabled || route.current !== sourceKey ||
        selected.articleId !== article.id || selected.articleVersionId !== article.currentVersionId) {
      throw new Error('正文或预览已变化，请重新确认')
    }
    setChanging(true)
    try {
      const created = await window.moliu.layouts.create(previewRequest(article, style, plan))
      if (route.current !== sourceKey) return
      if (created.articleVersionId !== article.currentVersionId || created.articleId !== article.id || !created.id) throw new Error('正文已更新，请刷新预览')
      snapshot.current(created)
    } finally { setChanging(false) }
  }
  return {
    branding: brand, brandError, failure, changing, retry: () => setAttempt(n => n + 1),
    applyTheme: (style: TemplateSettings) => replaceLayout(style, selected?.layoutConfigSnapshot?.plan),
    applyPlan: (plan?: LayoutPlan) => {
      if (!selected) return Promise.reject(new Error('请先选择排版稿'))
      return replaceLayout(snapshotPresentation(selected), plan)
    }
  }
}

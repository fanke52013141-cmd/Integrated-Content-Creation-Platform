import { NumberInput } from '../components/NumberInput'
import { LocalImageImport } from '../components/LocalImageImport'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { CheckCircle2, ClipboardList, CloudUpload, ExternalLink, FileUp, Images, KeyRound, Lightbulb, LoaderCircle, RotateCcw, Save, ScanSearch, Send, TestTube2, UploadCloud } from 'lucide-react'
import type { AccountProfileSummary, ArticleSummary, ArticleLayout, LayoutThemeInfo, DeliveryCheck, ProviderSummary, Publication, VisualAsset, WechatPublishChannel } from '../../../shared/contracts'
import type { CardGroup } from '../../../shared/publish-cards'
import { deliveryMismatch } from '../../../shared/publish-confirmation'
import { previewHeadlines, snapshotPresentation } from '../../../shared/preview-layout'
import { rememberPreview, usePublishingLayout } from '../hooks/usePublishingLayout'
import { useConfirm } from '../components/useConfirm'
import { ReleaseTitleEditor } from '../components/publishing/ReleaseTitleEditor'
import { LayoutTemplatePicker, matchesTemplate } from '../components/layout/LayoutTemplatePicker'
import { SemanticLayoutControl } from '../components/layout/SemanticLayoutControl'
import { FlowPreviewFrame } from '../components/layout/FlowPreviewFrame'
import { layoutPreviewDocument } from '../components/layout/preview-document'
import './publishing-preview.css'
import { layoutIdentityLabel, publishLayoutParams, resolvePublishLayout } from '../../../shared/publish-layout'
import type { RouteId } from '../components/Layout'
import type { ToastState } from '../components/Toast'
import { useSelectedArticle } from '../hooks/useSelectedArticle'
import { ImportDialog } from '../components/ImportDialog'
import { PendingImport } from '../components/PendingImport'
import { Select } from '../components/Select'
import { Segmented } from '../components/Segmented'
import { SourceBadge } from '../components/SourceBadge'
import { PageHeader } from '../components/PageHeader'
import { EmptyState } from '../components/EmptyState'
import { SavedVersionGate } from '../components/SavedVersionGate'
import { SourceWarnings } from '../components/layout/SourceWarnings'
import { errorMessage, formatDate, formatTimedDate, isSafeUrl, markdownTitle } from '../lib'
import { useReportWork } from '../active-work'
import { usePublishForm } from '../hooks/usePublishForm'
import { useWorkDraft } from '../hooks/useWorkDraft'

const statusNames: Record<Publication['status'], { label: string; badge: string }> = {
  draft: { label: '草稿箱', badge: 'primary' }, published: { label: '已发布', badge: 'success' },
  failed: { label: '推送失败', badge: 'danger' }, unknown: { label: '结果待确认', badge: 'warning' }
}

export function PublishingPage({ onNavigate, focusArticleId, focusLayoutId, focusArticleVersionId, requireLayoutChoice, currentAccount, showToast, hidden, platformTabs, onPreviewNewsPic }: {
  requireLayoutChoice?: boolean
  onNavigate(route: RouteId, params?: Record<string, string>, options?: { replace: boolean }): void
  focusArticleId?: string
  focusLayoutId?: string
  focusArticleVersionId?: string
  currentAccount?: AccountProfileSummary
  showToast(toast: ToastState): void
  hidden?: boolean
  platformTabs?: ReactNode
  onPreviewNewsPic?(group: CardGroup): void
}): React.JSX.Element {
  const [channel, setChannel] = useState<WechatPublishChannel>()
  const [articles, setArticles] = useState<ArticleSummary[]>([])
  const [layouts, setLayouts] = useState<ArticleLayout[]>()
  const [loadError, setLoadError] = useState('')
  const [themes, setThemes] = useState<LayoutThemeInfo[]>([])
  const [publications, setPublications] = useState<Publication[]>([])
  const [assets, setAssets] = useState<{ articleId: string; items: VisualAsset[] }>({ articleId: '', items: [] })
  const [appId, setAppId] = useState('')
  const [secret, setSecret] = useState('')
  const [enabled, setEnabled] = useState(false)
  const [busy, setBusy] = useState(false)
  const [collapsedTitleLayout, setCollapsedTitleLayout] = useState('')
  const [formReloadKey, setFormReloadKey] = useState(0)
  const [importOpen, setImportOpen] = useState(false)
  const [urls, setUrls] = useState<Record<string, string>>({})
  const [check, setCheck] = useState<DeliveryCheck>()
  const [checking, setChecking] = useState(false)
  /** 渲染级检测（阶段四）：真实浏览器测量溢出/叠字；推送前主进程还会自动再跑一遍 */
  const [renderResult, setRenderResult] = useState<{ layoutId: string; issues: Array<{ rule: string; message: string; hint?: string }> }>()
  const [renderChecking, setRenderChecking] = useState(false)
  const [providers, setProviders] = useState<ProviderSummary[]>([])
  const { confirm, ConfirmPortal } = useConfirm()
  useEffect(() => { void window.moliu.layouts.themes().then(setThemes).catch(() => undefined) }, [])
  useEffect(() => { void window.moliu.providers.list().then(setProviders).catch(() => undefined) }, [])
  const runRenderCheck = async (): Promise<void> => {
    if (!selectedLayout || renderChecking) return
    setRenderChecking(true)
    try {
      const issues = await window.moliu.layouts.renderCheck(selectedLayout.id)
      setRenderResult({ layoutId: selectedLayout.id, issues })
      showToast(issues.length
        ? { type: 'warning', message: `渲染检测发现 ${issues.length} 个问题：${issues[0]?.message ?? ''}` }
        : { type: 'success', message: '渲染检测通过：无溢出、无叠字' })
    } catch (error) {
      showToast({ type: 'error', message: `渲染检测失败：${errorMessage(error)}` })
    } finally {
      setRenderChecking(false)
    }
  }
  const explicitLayout = layouts && !requireLayoutChoice ? resolvePublishLayout(layouts, {
    articleId: focusArticleId, layoutId: focusLayoutId, articleVersionId: focusArticleVersionId
  }) : {}
  const { article, error: selectionError } = useSelectedArticle(!layouts || requireLayoutChoice ? '' : focusArticleId ?? explicitLayout.layout?.articleId ?? '', articles)
  // A handoff pins the fresh article revision; build its layout only while it is still current.
  const automatic = Boolean(focusArticleId && !requireLayoutChoice && focusLayoutId === undefined &&
    (focusArticleVersionId === undefined || article?.currentVersionId === focusArticleVersionId))
  const { layout: selectedLayout, error: layoutError } = automatic ? {} : explicitLayout
  const layoutId = selectedLayout?.id ?? ''
  const sourceWarnings = selectedLayout?.layoutConfigSnapshot?.structure?.warnings
  const checkMessage = checking ? '正在检查交付内容…'
    : !check?.ready ? '请完成上方检查项目。'
      : sourceWarnings?.length ? `可交付，另有 ${sourceWarnings.length} 项排版提醒` : '内容检查通过'
  const renderIssues = renderResult?.layoutId === layoutId ? renderResult.issues : []
  const currentLayout = Boolean(article && !article.reviewCandidateOf && selectedLayout && article.currentVersionId === selectedLayout.articleVersionId)
  const sourceVersion = article?.versions?.find(item => item.id === selectedLayout?.articleVersionId)?.versionNumber
  const layoutOptions = useMemo(() => {
    const versions = new Map(articles.map(item => [item.currentVersionId, item.versionCount]))
    for (const version of article?.versions ?? []) versions.set(version.id, version.versionNumber)
    return (layouts ?? []).filter(item => item.platform === 'wechat').map(item => {
      const version = versions.get(item.articleVersionId)
      return {
        value: item.id,
        label: `${layoutIdentityLabel(item, themes)} · ${item.title}`,
        hint: `${version ? `正文 V${version} · ` : ''}${formatTimedDate(item.createdAt)}`
      }
    })
  }, [layouts, themes, article, articles])
  // 旧链接第一次打开仍按文章挑最近的稿件；一旦解析成功就固定稿号，刷新不能悄悄换稿。
  useEffect(() => {
    if (hidden || !selectedLayout || (focusArticleId && focusLayoutId && focusArticleVersionId)) return
    onNavigate('publishing', publishLayoutParams(selectedLayout), { replace: true })
  }, [hidden, selectedLayout, focusArticleId, focusLayoutId, focusArticleVersionId, onNavigate])
  const chooseLayout = async (id: string): Promise<void> => {
    const item = layouts?.find(layout => layout.id === id && layout.platform === 'wechat')
    if (!item) return
    try {
      if (loaded) await flushForm()
      if (item.articleVersionId === article?.currentVersionId) rememberPreview(item)
      onNavigate('publishing', publishLayoutParams(item))
    } catch (reason) { showToast({ type: 'error', message: errorMessage(reason) }) }
  }
  const coverAssets = (assets.articleId === article?.id ? assets.items : []).filter(asset => asset.kind === 'cover')
  const authorDefault = articles.find(item => item.id === article?.id)?.accountId === currentAccount?.id ? currentAccount?.name ?? '' : ''
  const { form, loaded: formLoaded, error: formError, update, flushForm, reviewDigest, reviewTitle } = usePublishForm(selectedLayout ? article : undefined, channel?.appId ?? '', layoutId, authorDefault, formReloadKey)
  // 过期快照只读，避免将旧稿的交付信息误写到当前正文。
  const loaded = formLoaded && currentLayout
  const draft = useWorkDraft(article?.id ?? '', article?.rawMarkdown ?? '', article?.currentVersionId ?? '')
  const saved = !draft.dirty && !draft.conflict && draft.status === 'saved'
  const preview = usePublishingLayout({
    article, layouts, selected: selectedLayout, automatic, enabled: !hidden && saved && !article?.reviewCandidateOf,
    onSnapshot: layout => {
      rememberPreview(layout)
      setLayouts(current => current?.some(item => item.id === layout.id) ? current : [layout, ...(current ?? [])])
      onNavigate('publishing', publishLayoutParams(layout), { replace: true })
    }
  })
  const presentation = selectedLayout ? snapshotPresentation(selectedLayout) : undefined
  const frameDoc = useMemo(() => selectedLayout ? layoutPreviewDocument(selectedLayout.html) : '', [selectedLayout?.html])
  const fieldsDisabled = !loaded || !saved || busy || preview.changing
  const openIllustrations = async (): Promise<void> => {
    if (!article || fieldsDisabled) return
    try { await flushForm(); onNavigate('visuals', { articleId: article.id }) }
    catch (error) { showToast({ type: 'error', message: errorMessage(error) }) }
  }

  const selectedCover = coverAssets.find(item => item.id === form.coverAssetId)
  const publishTitle = form.publishTitle?.trim() || selectedLayout?.title || markdownTitle(article?.rawMarkdown ?? '')
  const titleMode = previewHeadlines(selectedLayout, currentLayout ? publishTitle : '')
  const collapsedTitle = titleMode === 'same' && collapsedTitleLayout === layoutId
  const setBodyTitle = async (showTitleInBody: boolean) => {
    if (fieldsDisabled || !presentation || formError) return
    try {
      await flushForm()
      await preview.applyTheme({ ...presentation, styleConfig: { ...presentation.styleConfig, showTitleInBody } })
    } catch (reason) { showToast({ type: 'error', message: errorMessage(reason) }) }
  }
  const channelReady = Boolean(channel?.enabled && channel.hasAppSecret && channel.appId && channel.lastTestStatus === 'success')
  const unresolvedDrafts = publications.filter(item => item.status === 'unknown' && !item.externalDraftId && !item.resolution?.publishTask)
  const pendingFor = (articleId?: string, versionId?: string, target?: string) => unresolvedDrafts.find(item =>
    item.articleId === articleId && item.articleVersionId === versionId && (!item.snapshot?.appId || item.snapshot.appId === target))
  const pendingDraft = pendingFor(article?.id, selectedLayout?.articleVersionId, channel?.appId)
    ?? publications.find(item => item.status === 'unknown' && item.externalDraftId && item.articleId === article?.id && item.snapshot?.appId === channel?.appId)
  const input = { articleId: article?.id ?? '', layoutId, appId: channel?.appId, publishTitle: form.publishTitle?.trim() || undefined, publishTitleVersionId: form.publishTitleVersionId, coverAssetId: selectedCover?.id, thumbMediaId: selectedCover ? undefined : form.thumbMediaId.trim() || undefined,
    author: form.author.trim() || undefined, digest: form.digest.trim() || undefined, digestSource: form.digestSource, digestVersionId: form.digestVersionId, contentSourceUrl: form.contentSourceUrl.trim() || undefined }
  // 改过版本、发布标题、摘要、封面或目标账号后，不显示前一份交付的完成状态。
  const currentPublications = publications.filter(item =>
    currentLayout && item.articleId === article?.id && item.articleVersionId === article?.currentVersionId &&
    item.layoutId === layoutId && Boolean(channel?.appId) && item.snapshot?.appId === channel?.appId &&
    item.snapshot?.input && selectedLayout && item.snapshot.html === selectedLayout.html &&
    !deliveryMismatch(item.snapshot.input, input, selectedLayout.title))
  const hasDraftInWechat = currentPublications.some(item => item.status === 'draft' || item.status === 'published')
  const hasPublishedLink = currentPublications.some(item => item.status === 'published' && Boolean(item.publishedUrl))
  const currentStep = !selectedLayout || !currentLayout || reviewTitle || reviewDigest ? 'prepare' : !channelReady ? 'channel' : !check?.ready ? 'prepare' : !hasDraftInWechat ? 'push' : !hasPublishedLink ? 'publish' : 'done'
  const fieldIssue = reviewTitle || reviewDigest || publishTitle.length > 32 || form.digest.length > 120 || Boolean(formError)
  const channelEdited = appId.trim() !== (channel?.appId ?? '') || Boolean(secret) || enabled !== Boolean(channel?.enabled)
  const canPush = !fieldsDisabled && !fieldIssue && !channelEdited && channelReady && !pendingDraft && check?.ready && !checking
  const publishBlock = (record: Publication): string | undefined => {
    if (!record.snapshot?.input || !record.snapshot.html) return '缺少交付快照，请重新预览并推送'
    if (!article || !selectedLayout || !currentLayout || !saved || record.articleVersionId !== article.currentVersionId) return '请选择当前正文版本的草稿'
    if (record.articleId !== article.id || record.layoutId !== layoutId || record.snapshot.html !== selectedLayout.html) return '与当前排版不同，请核对后重新推送'
    if (channelEdited || !channelReady || record.snapshot.appId !== channel?.appId) return '请核对目标公众号及连接状态'
    const mismatch = deliveryMismatch(record.snapshot.input, input, selectedLayout.title)
    if (mismatch) return mismatch
    if (pendingDraft) return '上次提交结果未明，请先核对'
    if (!loaded || fieldIssue || checking || !check?.ready || preview.changing) return '请完成当前交付检查'
    return undefined
  }
  useReportWork(article ? { articleId: article.id, title: markdownTitle(article.rawMarkdown), accountId: article.accountId, versionCount: article.versionCount, status: article.status, savedMarkdown: article.rawMarkdown, currentVersionId: article.currentVersionId } : {}, 'publishing')

  const refresh = async (): Promise<void> => {
    const [nextChannel, result, nextLayouts, nextPublications] = await Promise.all([
      window.moliu.publishing.getWechatChannel(), window.moliu.articles.listSummaries({ limit: 30 }), window.moliu.layouts.list(), window.moliu.publishing.list()
    ])
    setLoadError('')
    setChannel(nextChannel); setArticles(result.items); setLayouts(nextLayouts); setPublications(nextPublications)
    setAppId(nextChannel.appId); setEnabled(nextChannel.enabled)
  }
  const load = (): void => { void refresh().catch(reason => setLoadError(errorMessage(reason))) }
  useEffect(load, [])
  useEffect(() => {
    let alive = true
    if (!article) { setAssets({ articleId: '', items: [] }); return }
    const id = article.id
    void window.moliu.visuals.list(id).then(packs => Promise.all(packs.map(pack => window.moliu.visuals.listAssets(pack.id)))).then(groups => {
      if (alive) setAssets({ articleId: id, items: groups.flat() })
    }).catch(reason => { if (alive) showToast({ type: 'error', message: `封面读取失败：${errorMessage(reason)}` }) })
    return () => { alive = false }
  }, [article?.id, article?.currentVersionId, publications.length])
  useEffect(() => {
    let alive = true
    setCheck(undefined)
    if (!loaded || !article || !selectedLayout || !currentLayout || !saved || fieldIssue) { setChecking(false); return }
    setChecking(true)
    const timer = window.setTimeout(() => {
      void window.moliu.publishing.preflight(input).then(value => { if (alive) setCheck(value) })
        .catch(reason => { if (alive) setCheck({ ready: false, issues: [errorMessage(reason)], localImageCount: 0, title: selectedLayout.title, articleVersionNumber: article.versionCount, appId: channel?.appId ?? '' }) })
        .finally(() => { if (alive) setChecking(false) })
    }, 200)
    return () => { alive = false; window.clearTimeout(timer) }
  }, [loaded, saved, fieldIssue, form.publishTitleVersionId, article?.id, article?.currentVersionId, layoutId, channel?.appId, channel?.enabled, form.publishTitle, form.coverAssetId, form.thumbMediaId, form.author, form.digest, form.digestSource, form.digestVersionId, pendingDraft?.id, form.contentSourceUrl, selectedCover?.id, draft.dirty, draft.status])

  const perform = async (operation: () => Promise<void>): Promise<void> => {
    setBusy(true)
    try { await operation() } catch (reason) { await refresh().catch(() => undefined); showToast({ type: 'error', message: errorMessage(reason) }) }
    finally { setBusy(false) }
  }
  const returnToArticle = async () => {
    if (!article) return
    try {
      if (loaded) await flushForm()
      onNavigate('articles', { articleId: article.id })
    } catch (reason) { showToast({ type: 'error', message: errorMessage(reason) }) }
  }
  const syncHeading = async () => {
    if (!article || !selectedLayout || fieldsDisabled || !form.publishTitle?.trim() || publishTitle.length > 32) return
    const approved = await confirm({ title: '同步到正文标题？', confirmLabel: '同步并生成新版',
      message: '将正文标题改为「' + publishTitle + '」，保存为同篇新版本，并用当前模板重新排版。原版保留，封面图片不会改动。' })
    if (!approved) return
    await perform(async () => {
      await draft.flush()
      await flushForm()
      const next = await window.moliu.articles.applyPublishTitle({
        articleId: article.id, title: publishTitle, expectedVersionId: article.currentVersionId
      })
      await draft.markSaved({ currentVersionId: next.currentVersionId, consumedContent: article.rawMarkdown })
      rememberPreview(selectedLayout)
      setLayouts(undefined)
      await refresh()
      onNavigate('publishing', { articleId: next.id }, { replace: true })
      showToast({ type: 'success', message: '正文标题已同步，已保存为 V' + next.versionCount })
    })
  }
  const exportHtml = () => perform(async () => {
    if (!selectedLayout || !currentLayout || !saved) return
    const result = await window.moliu.app.exportLayout({ layoutId: selectedLayout.id })
    if (result.path) showToast({ type: 'success', message: '已导出 HTML：' + result.path })
  })
  const save = () => perform(async () => {
    await window.moliu.publishing.saveWechatChannel({ appId: appId.trim(), appSecret: secret.trim() || undefined, enabled })
    setSecret(''); await refresh(); showToast({ type: 'success', message: enabled ? '公众号已验证并加密保存' : '公众号连接已停用' })
  })
  const test = () => perform(async () => {
    const result = await window.moliu.publishing.testWechatChannel({ appId: appId.trim(), appSecret: secret.trim() || undefined, enabled })
    showToast({ type: 'success', message: `${result.message} · ${result.latencyMs}ms` })
  })
  const report = async (result: Publication): Promise<void> => {
    await refresh()
    showToast({ type: result.status === 'draft' ? 'success' : result.status === 'unknown' ? 'warning' : 'error', message: result.status === 'draft' ? '已进入公众号草稿箱，请到公众号后台正式发布' : result.errorMessage ?? '推送未完成' })
  }
  const push = () => perform(async () => {
    if (!canPush) throw new Error('排版稿或正文已变化，请重新确认交付预览')
    await draft.flush()
    await flushForm(true)
    await report(await window.moliu.publishing.pushWechatDraft(input))
  })
  const retry = (publication: Publication) => perform(async () => {
    const block = publishBlock(publication)
    if (block) throw new Error(block)
    await draft.flush()
    await flushForm()
    await report(await window.moliu.publishing.retry(publication.id))
  })
  /** 发表（freepublish）：不可撤回且占用当日次数，HITL 确认先行 */
  const publishNow = async (publication: Publication) => {
    const block = publishBlock(publication)
    if (block) return showToast({ type: 'warning', message: block })
    const approved = await confirm({ title: '确认发表到公众号？', confirmLabel: '确认发表', danger: true,
      message: '将在 ' + channel?.appId + ' 发表「' + publishTitle + '」（正文 V' + article?.versionCount + '）。此操作不可撤回，并占用当日发表次数。' })
    if (!approved) return
    await perform(async () => {
      await draft.flush()
      await flushForm()
      const result = await window.moliu.publishing.publish({ publicationId: publication.id, expected: input })
      await refresh()
      showToast(result.status === 'published'
        ? { type: 'success', message: '已发表成功' + (result.publishedUrl ? '：' + result.publishedUrl : '') }
        : { type: 'warning', message: result.errorMessage || '发表结果待确认，请先核对，不要重复提交' })
    })
  }
  const checkPublish = (publication: Publication) => perform(async () => {
    const result = await window.moliu.publishing.checkPublish({ publicationId: publication.id })
    await refresh()
    showToast({ type: result.status === 'published' ? 'success' : 'warning', message: result.status === 'published' ? `核对完成：已发表${result.publishedUrl ? ` ${result.publishedUrl}` : ''}` : result.errorMessage ?? '发表仍在公众号侧处理，稍后可再核对' })
  })
  const previewNewsPic = () => perform(async () => {
    if (!article || !onPreviewNewsPic || fieldIssue) return
    await draft.flush()
    await flushForm()
    const group = await window.moliu.publishCards.fromArticleImages(article.id, article.currentVersionId)
    const title = form.publishTitle?.trim() || (selectedLayout?.articleVersionId === article.currentVersionId ? selectedLayout.title : group.title)
    group.title = title
    group.forms['wechat-newspic'] = { ...group.forms['wechat-newspic'], title, digest: form.digest.trim() }
    onPreviewNewsPic(group)
  })
  const markPublished = async (publication: Publication): Promise<void> => {
    const url = urls[publication.id]?.trim(); if (!url) return
    await perform(async () => { await window.moliu.publishing.update({ id: publication.id, status: 'published', publishedUrl: url }); await refresh(); showToast({ type: 'success', message: '发布链接已记录' }) })
  }
  const saveRetro = async (publication: Publication, retro: { goal: string; result: string; lesson: string; metrics?: import('../../../shared/contracts').PublicationMetrics }): Promise<void> => {
    await perform(async () => { await window.moliu.publishing.saveRetro({ id: publication.id, ...retro }); await refresh(); showToast({ type: 'success', message: '发布复盘已保存' }) })
  }
  const rememberLesson = async (publication: Publication, lesson: string): Promise<void> => {
    const profileId = (await window.moliu.articles.getSummary(publication.articleId))?.accountId
    if (!profileId) return showToast({ type: 'error', message: '这篇文章还没有绑定账号定位' })
    await perform(async () => { const result = await window.moliu.accounts.addMemory({ profileId, insight: lesson, source: '发布复盘' }); showToast({ type: 'info', message: result.created ? '经验已写入账号记忆' : '这条经验已经记录过' }) })
  }
  const openUrl = (url: string): void => { void window.moliu.app.openExternal(url).catch(reason => showToast({ type: 'error', message: errorMessage(reason) })) }
  const uploadCover = () => perform(async () => {
    if (!selectedCover) return
    const updated = await window.moliu.publishing.uploadWechatCover({ assetId: selectedCover.id })
    setAssets(current => ({ ...current, items: current.items.map(asset => asset.id === updated.id ? updated : asset) }))
    showToast({ type: 'success', message: '封面已上传到当前公众号' })
  })
  const focusPublishStep = (id: string): void => {
    const target = document.getElementById(id)
    if (target instanceof HTMLDetailsElement) target.open = true
    window.requestAnimationFrame(() => target?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
  }

  const copyFields = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText([
        publishTitle, form.digest && `摘要\n${form.digest}`, form.author && `作者\n${form.author}`,
        form.contentSourceUrl && `原文链接\n${form.contentSourceUrl}`
      ].filter(Boolean).join('\n\n'))
      showToast({ type: 'success', message: '已复制发布字段' })
    } catch (error) { showToast({ type: 'error', message: errorMessage(error) }) }
  }

  const copyBody = async (mode: 'wechat' | 'placeholders'): Promise<void> => {
    if (!selectedLayout) return
    try {
      await window.moliu.clipboard.prepareLayout(selectedLayout.id, mode)
      showToast({ type: 'success', message: '已复制公众号正文' })
    } catch (error) { showToast({ type: 'error', message: errorMessage(error) }) }
  }

  return <div className="page publishing-page release-workspace" hidden={hidden}>
    {ConfirmPortal}
    <PageHeader
      title="发布管理"
      tabs={platformTabs}
      actions={<>
        <PendingImport stage="publish-form" onCompleted={({ articleId, articleVersionId, layoutId }) => {
          onNavigate('publishing', { articleId, articleVersionId, layoutId })
          setFormReloadKey(current => current + 1)
          void refresh().catch(error => showToast({ type: 'error', message: errorMessage(error) }))
        }} />
        {currentLayout && <button className="button secondary" onClick={() => setImportOpen(true)}><FileUp size={16} />导入交付信息</button>}
      </>}
    />
    {selectionError && <p className="inline-alert" role="alert">{selectionError}</p>}
    <SavedVersionGate article={article} onSaved={refresh} onNavigate={onNavigate} />
    <div className="page-workspace release-scroll">
    <div className="publication-workspace" data-release-step={currentStep}>
    <div className="publication-main-column">
    <section id="publish-preflight" className="publish-draft">
      <header className="publish-section-head">
        <div><h3>预览发布 <SourceBadge source={form.importSource} /></h3>
          {selectedLayout && <p>{layoutIdentityLabel(selectedLayout, themes)} · 正文 V{sourceVersion ?? article?.versionCount ?? '…'}</p>}
        </div>
        <div className="release-header-actions">
          {article && <button className="button ghost compact" disabled={busy || preview.changing} onClick={() => void returnToArticle()}>返回正文</button>}
          {(layoutOptions.length > 0 || layoutId) && <Select value={layoutId} disabled={busy || !layouts || preview.changing} onChange={id => void chooseLayout(id)} ariaLabel="排版稿" placeholder="选择历史排版稿" detailed options={layoutOptions} />}
        </div>
      </header>
      {loadError ? <p className="inline-alert" role="alert">读取交付信息失败：{loadError} <button className="text-button" onClick={load}>重试</button></p>
        : layoutError ? <p className="inline-alert" role="alert">{layoutError}<button className="text-button" onClick={() => onNavigate('layouts', focusArticleId ? { articleId: focusArticleId } : undefined)}>返回排版</button></p>
        : !layouts ? <p role="status">正在读取排版稿…</p>
        : article?.reviewCandidateOf ? <p role="status" className="inline-alert">这是评审备选稿，不会直接发布。请先在原文中对比、采纳。
          <button type="button" className="text-button" onClick={() => onNavigate('reviews', {
            articleId: article.reviewCandidateOf!.articleId, compareCandidateId: article.id
          })}>回原文对比</button></p>
        : preview.failure ? <p role="alert" className="inline-alert">自动排版失败：{preview.failure}
          <button className="text-button" onClick={() => { preview.retry(); load() }}>重新预览</button></p>
        : automatic ? <p role="status">{selectionError || (draft.dirty || draft.conflict ? '请先处理正文修改' : '正在用当前正文生成手机预览…')}</p>
        : selectedLayout && article && presentation ? <>
        {!currentLayout && <p className="inline-alert" role="status">正文已有 V{article.versionCount}，这份旧排版只可查看。
          <button className="text-button" onClick={() => onNavigate('publishing', { articleId: article.id })}>预览最新正文</button></p>}
        <div className="release-grid">
          <div className="release-info">
            <label className="field"><span>文章模板</span>
              <LayoutTemplatePicker themes={themes} active={preview.branding?.active ?? null} saved={preview.branding?.templates ?? []}
                current={presentation} savedId={preview.branding?.templates.find(item => matchesTemplate(item, presentation))?.id}
                label="文章模板" disabled={fieldsDisabled || !preview.branding || Boolean(formError)}
                onChange={choice => void flushForm().then(() => preview.applyTheme(choice)).catch(error => showToast({ type: 'error', message: errorMessage(error) }))} />
            </label>
            {preview.brandError && <span className="inline-alert">{preview.brandError} <button className="text-button" onClick={preview.retry}>重试</button></span>}
            {currentLayout && <ReleaseTitleEditor key={'titles:' + article.id + ':' + article.currentVersionId} article={article} originalTitle={selectedLayout.title} disabled={fieldsDisabled}
              form={form} providers={providers} reviewTitle={reviewTitle} reviewDigest={reviewDigest} update={update} onSync={() => void syncHeading()} />}
            {currentLayout && <div className="release-cover">
              <label className="field"><span>封面图片</span><Select value={selectedCover?.id ?? ''} onChange={value => update({ coverAssetId: value, thumbMediaId: '' })} disabled={fieldsDisabled}
                ariaLabel="封面图片" placeholder="选择本篇封面" options={[{ value: '', label: '不选择封面' }, ...coverAssets.map(asset => ({ value: asset.id, label: asset.prompt.slice(0, 40) || '封面图片' }))]} /></label>
              <div className="release-cover-actions">
                {selectedCover?.url && <img className="delivery-cover" src={selectedCover.url} alt="将要交付的封面" />}
                {!fieldsDisabled && <LocalImageImport articleId={article.id} kind="cover" onImported={asset => {
                  if (update({ coverAssetId: asset.id, thumbMediaId: '' })) setAssets(current => ({ articleId: article.id, items: [...current.items, asset] }))
                }} />}
                <button className="text-button" disabled={fieldsDisabled} onClick={() => void openIllustrations()}>为本文配图</button>
              </div>
              {selectedCover && <small className="micro-copy">封面文字不会自动更新，请核对图片中的标题。</small>}
            </div>}
            {currentLayout && <details className="delivery-extra"><summary>作者、原文链接与素材标识</summary>
              <label className="field"><span>作者</span><input name="author" disabled={fieldsDisabled} value={form.author} onChange={event => update({ author: event.target.value })} maxLength={100} /></label>
              <label className="field"><span>原文链接（可选）</span><input type="url" name="sourceUrl" disabled={fieldsDisabled} value={form.contentSourceUrl} onChange={event => update({ contentSourceUrl: event.target.value })} /></label>
              <label className="field"><span>封面素材标识</span><input name="thumbMediaId" disabled={fieldsDisabled} value={form.thumbMediaId} onChange={event => update({ thumbMediaId: event.target.value, coverAssetId: '' })} /></label>
            </details>}
            {currentLayout && <SemanticLayoutControl key={'semantics:' + article.id + ':' + article.currentVersionId} article={article} layout={selectedLayout} providers={providers}
              disabled={fieldsDisabled || Boolean(formError)} showToast={showToast} onApply={async plan => { await flushForm(); await preview.applyPlan(plan) }} />}
            <details className="release-advanced"><summary>高级排版</summary>
              {currentLayout && titleMode === 'external-only' && <button className="text-button" disabled={fieldsDisabled || Boolean(formError)} onClick={() => void setBodyTitle(true)}>在正文中显示原题</button>}
              <button className="text-button" disabled={busy || preview.changing} onClick={() => onNavigate('layouts', { articleId: article.id })}>打开文章排版工作台</button>
              <button className="text-button" disabled={busy || renderChecking || preview.changing} onClick={() => void runRenderCheck()}><ScanSearch size={14} />{renderChecking ? '检测中…' : '渲染检测'}</button>
            </details>
            <SourceWarnings key={layoutId} items={sourceWarnings} />
            {formError && <p className="inline-alert" role="alert">{formError}</p>}
            {channelEdited && <p role="status" className="inline-alert">连接信息已修改，保存并验证后才能提交。</p>}
            {check && !check.ready && <ul className="delivery-issues" role="status">{check.issues.map(issue => <li key={issue}>{issue}
              {/封面/.test(issue) && <button className="text-button" onClick={() => void openIllustrations()}>去配图选封面</button>}
              {/排版稿有/.test(issue) && <button className="text-button" onClick={() => onNavigate('layouts', { articleId: article.id })}>检查排版</button>}
            </li>)}</ul>}
            {pendingDraft && <button type="button" className="text-button" onClick={() => focusPublishStep('delivery-' + pendingDraft.id)}>去核对上次推送</button>}
            {renderIssues.length > 0 && <ul className="delivery-issues" role="status">{renderIssues.map(issue => <li key={issue.rule + issue.message}>{issue.message}{issue.hint && <span className="micro-copy">（{issue.hint}）</span>}</li>)}</ul>}
          </div>
          <section className="delivery-preview release-phone" aria-label="手机阅读效果">
            <div className="release-phone-label"><span>手机预览</span><small>{preview.changing ? '更新中…' : currentLayout ? '正文 V' + article.versionCount : '历史排版稿'}</small></div>
            {titleMode !== 'external-only' && <div className="release-title-mode">
              <span>{titleMode === 'different' ? '上方是发布标题，正文保留原题。'
                : collapsedTitle ? '正在比较单标题效果；当前发布稿仍会显示两个同名标题。' : '公众号标题和正文标题将分别显示。'}</span>
              {titleMode === 'same' && <button type="button" className="text-button" onClick={() => setCollapsedTitleLayout(collapsedTitle ? '' : layoutId)}>
                {collapsedTitle ? '返回实际预览' : '比较单标题效果'}
              </button>}
              {currentLayout && <button type="button" className="text-button" title="仅生成新排版稿，保留正文和原模板" disabled={fieldsDisabled || Boolean(formError)}
                onClick={() => void setBodyTitle(false)}>只保留发布标题</button>}
            </div>}
            <div className="release-paper" key={layoutId}>
              {!collapsedTitle && <strong>{currentLayout ? publishTitle : selectedLayout.title}</strong>}
              {currentLayout && form.author && <small>{form.author}</small>}
              <FlowPreviewFrame className="release-frame" title="公众号手机预览" srcDoc={frameDoc} />
            </div>
          </section>
        </div>
        </> : article || selectedLayout ? <p role="status">正在载入正文…</p>
          : <EmptyState icon={Send} title={requireLayoutChoice && layoutOptions.length ? '请先选择要交付的公众号排版稿' : '还没有可交付的排版稿'}
            actionLabel="去写文章" onAction={() => onNavigate('articles', focusArticleId ? { articleId: focusArticleId } : undefined)} />}
      {currentLayout && <footer className="publish-section-foot">
        <span className="micro-copy" role="status">{!channelReady ? '未连接公众号，仍可复制、导出' : checkMessage}</span>
        <details className="article-more-actions delivery-more-actions"
          onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) event.currentTarget.open = false }}
          onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.currentTarget.open = false; event.currentTarget.querySelector('summary')?.focus() } }}>
          <summary className="button secondary compact">更多操作</summary>
          <div onClick={event => { if ((event.target as HTMLElement).closest('button, a')) event.currentTarget.parentElement?.removeAttribute('open') }}>
            <button className="button ghost compact" disabled={fieldsDisabled || fieldIssue} onClick={() => void copyFields()}>复制发布字段</button>
            <button className="button ghost compact" disabled={fieldsDisabled} onClick={() => void copyBody('placeholders')}>复制正文，手动插图</button>
            {selectedCover && <a className="button ghost compact" href={selectedCover.url} download={selectedCover.fileName}>下载封面</a>}
            <button className="button ghost compact" disabled={fieldsDisabled || !selectedCover || !channelReady || channelEdited} onClick={() => void uploadCover()}><UploadCloud size={16} />上传封面</button>
            <button className="button ghost compact" disabled={fieldsDisabled || fieldIssue || !onPreviewNewsPic || (!selectedCover && !article?.rawMarkdown.includes('moliu-asset://'))} onClick={() => void previewNewsPic()}><Images size={16} />预览小绿书</button>
          </div>
        </details>
        <button className="button secondary compact" disabled={fieldsDisabled} onClick={() => void exportHtml()}>导出 HTML</button>
        <button className="button secondary compact" disabled={fieldsDisabled} onClick={() => void copyBody('wechat')}>复制图文（带格式）</button>
        <button className="button primary compact" disabled={!canPush} onClick={() => void push()}><CloudUpload size={16} />推送草稿箱</button>
      </footer>}
    </section>
    <section id="publication-log" className="publication-log"><header className="publish-section-head"><div><h3><Send size={16} />交付记录与复盘</h3></div>
      {/* 草稿箱直达：推送成功后省去"手动开浏览器 → 找到后台"的跳转成本 */}
      <button className="button ghost compact" disabled={busy} onClick={() => { void window.moliu.app.openExternal('https://mp.weixin.qq.com/').then(ok => { if (!ok) showToast({ type: 'error', message: '打开外部链接失败，请手动访问 mp.weixin.qq.com' }) }) }} title="打开微信公众平台后台，核对草稿箱里的排版效果"><ExternalLink size={16} />打开公众号后台</button>
    </header>
      {publications.length ? publications.map(item => <PublicationRow key={item.id} item={item} url={urls[item.id] ?? ''} canRemember={true}
        publishBlock={item.status === 'draft' || item.status === 'failed' ? publishBlock(item) : undefined}
        retryBlocked={Boolean(item.status === 'failed' && pendingFor(item.articleId, item.articleVersionId, item.snapshot?.appId))}
        onUrl={value => setUrls(current => ({ ...current, [item.id]: value }))} onPublished={() => markPublished(item)} onRetry={() => retry(item)} onOpen={openUrl}
        onPublish={() => publishNow(item)} onCheckPublish={() => checkPublish(item)}
        onResolve={(decision, note, remoteId) => perform(async () => { await window.moliu.publishing.resolveUnknown({ id: item.id, decision, note, remoteId: remoteId || undefined, expectedUpdatedAt: item.updatedAt }); await refresh() })}
        onSaveRetro={retro => saveRetro(item, retro)} onRemember={lesson => rememberLesson(item, lesson)} busy={busy} />)
        : <EmptyState icon={Send} title="暂无交付记录" />}
    </section>
    </div>
    <details id="publish-channel" className="publish-channel">
      <summary className="release-target">
        <span><KeyRound size={15} />目标公众号：{channel?.appId || '未连接'}</span>
        <span className={`status-pill ${channelReady ? 'success' : channel?.hasAppSecret ? 'muted' : 'danger'}`}>{channelReady ? '验证通过' : channel?.lastTestStatus === 'failure' ? '验证失败' : channel?.hasAppSecret ? '待验证' : '未配置'}</span>
        <span>{channelReady ? '连接设置' : '配置连接'}</span>
      </summary>
        <div className="publish-fields">
          <label className="field"><span>AppID</span><input name="appId" disabled={busy} autoComplete="off" placeholder="wx…" value={appId} onChange={event => setAppId(event.target.value)} /></label>
          <label className="field"><span>AppSecret {channel?.hasAppSecret && <em>同一公众号留空保留密钥</em>}</span><input type="password" name="appSecret" disabled={busy} autoComplete="new-password" value={secret} onChange={event => setSecret(event.target.value)} /></label>
          <label className="publish-enabled"><input type="checkbox" disabled={busy} checked={enabled} onChange={event => setEnabled(event.target.checked)} />启用连接</label>
        </div>
        <footer className="publish-section-foot"><span style={{ flex: 1 }} />
          <button className="button secondary" disabled={busy} onClick={() => void test()}><TestTube2 size={16} />测试当前配置</button>
          <button className="button secondary" disabled={busy || !appId.trim()} title={!appId.trim() ? '填写 AppID 后可保存' : undefined} onClick={() => void save()}><Save size={16} />{enabled ? '验证并保存' : '保存并停用'}</button></footer>
    </details>
    </div>
    </div>
    <ImportDialog
      open={importOpen}
      kind="publish-form"
      targetFields={['appId', 'publishTitle', 'coverAssetId', 'thumbMediaId', 'author', 'digest', 'contentSourceUrl']}
      associations={{ articleId: article?.id, articleVersionId: selectedLayout?.articleVersionId, layoutId }}
      onClose={() => setImportOpen(false)}
      onImported={() => setFormReloadKey((current) => current + 1)}
      showToast={showToast}
    />
  </div>
}

function PublicationRow({ item, url, retryBlocked, publishBlock, canRemember, onUrl, onPublished, onRetry, onOpen, onPublish, onCheckPublish, onSaveRetro, onRemember, onResolve, busy }: {
  item: Publication
  url: string
  retryBlocked: boolean
  publishBlock?: string
  canRemember: boolean
  onUrl(value: string): void
  onPublished(): Promise<void>
  onRetry(): Promise<void>
  onOpen(url: string): void
  onPublish(): void
  onCheckPublish(): Promise<void>
  onSaveRetro(retro: { goal: string; result: string; lesson: string; metrics?: import('../../../shared/contracts').PublicationMetrics }): Promise<void>
  onResolve(decision: 'received' | 'not-received' | 'unresolved' | 'not-published', note: string, remoteId: string): Promise<void>
  onRemember(lesson: string): Promise<void>
  busy: boolean
}): React.JSX.Element {
  const [resolutionNote, setResolutionNote] = useState('')
  const [remoteId, setRemoteId] = useState('')
  const [decision, setDecision] = useState<'received' | 'not-received' | 'unresolved'>('unresolved')
  const status = statusNames[item.status]
  const [retro, setRetro] = useState({ goal: item.retro?.goal ?? '', result: item.retro?.result ?? '', lesson: item.retro?.lesson ?? '', metrics: item.retro?.metrics ?? {} })
  const [savingRetro, setSavingRetro] = useState(false)
  const unchanged = retro.goal === (item.retro?.goal ?? '') && retro.result === (item.retro?.result ?? '') && retro.lesson === (item.retro?.lesson ?? '') && JSON.stringify(retro.metrics) === JSON.stringify(item.retro?.metrics ?? {})
  const hasRetro = Boolean(item.retro)
  return (
    <div className="publication-row" id={'delivery-' + item.id}>
      <div className="publication-main">
        <div className="publication-title">
          <strong>{item.title}</strong>
          <span className={`badge ${status.badge}`}>{status.label}</span>
        </div>
        <small>{formatDate(item.updatedAt)}{item.snapshot?.appId ? ` · 公众号 ${item.snapshot.appId}` : ''} · 封面 {item.thumbMediaId ? '已设置' : '未设置'}</small>
        {item.errorMessage && <em>{item.errorMessage}</em>}
        {publishBlock && <small>{publishBlock}</small>}
        {item.resolution?.publishTask && <small>发表任务已登记（{formatDate(item.resolution.publishTask.checkedAt)}），等待公众号侧出结果后可点「核对发表结果」</small>}
        {item.resolution && !item.resolution.publishTask && <small>人工核对：{formatDate(item.resolution.checkedAt)} · {item.resolution.note}</small>}
        {item.retryOf && <small>本次重推源自记录 {item.retryOf.slice(0, 8)}</small>}
      </div>
      {item.status === 'unknown' ? <div className="publication-actions">
        {item.resolution?.publishTask && <button className="button secondary compact" disabled={busy} onClick={() => void onCheckPublish()}><RotateCcw size={16} />核对发表结果</button>}
        <button className="button ghost compact" onClick={() => onOpen('https://mp.weixin.qq.com/')}>打开草稿箱核对</button>
        {item.externalDraftId && !item.resolution?.publishTask && <>
          <small>请先到公众号后台核实。已发表可登记链接；确认未发表后填写核对说明，不会自动重发。</small>
          <input type="url" aria-label="已发表链接" value={url} onChange={event => onUrl(event.target.value)} placeholder="正式文章链接" />
          <button className="button secondary compact" disabled={busy || !url.trim()} onClick={() => void onPublished()}>登记已发表链接</button>
          <input aria-label="未发表核对说明" value={resolutionNote} onChange={event => setResolutionNote(event.target.value)} placeholder="核对时间、公众号及判断依据" maxLength={2000} />
          <button className="button ghost compact" disabled={busy || !resolutionNote.trim()} onClick={() => void onResolve('not-published', resolutionNote, '')}>已确认未发表</button>
        </>}
        {!item.externalDraftId && !item.resolution?.publishTask && <><label className="field"><span>核对结果</span><Segmented ariaLabel="核对结果" value={decision} onChange={value => setDecision(value)} options={[{value:'unresolved',label:'仍不确定'},{value:'received',label:'确认已收到'},{value:'not-received',label:'确认未收到，允许重推'}]} /></label>
        <input aria-label="核对说明" value={resolutionNote} onChange={event => setResolutionNote(event.target.value)} placeholder="核对时间、公众号及判断依据" maxLength={2000} />
        {decision === 'received' && <input aria-label="远端草稿标识" value={remoteId} onChange={event => setRemoteId(event.target.value)} placeholder="已收到的草稿标识（选填）" maxLength={200} />}
        <button className="button secondary compact" disabled={busy || !resolutionNote.trim()} onClick={() => void onResolve(decision, resolutionNote, decision === 'received' ? remoteId : '')}>保存核对结果</button></>}
      </div> : item.status === 'draft' ? (
        <div className="publication-actions">
          <input type="url" inputMode="url" name="publishedUrl" autoComplete="off" spellCheck={false} autoCapitalize="off" autoCorrect="off" value={url} onChange={(event) => onUrl(event.target.value)} placeholder="粘贴正式文章链接…" />
          <button className="button ghost compact" onClick={() => onOpen('https://mp.weixin.qq.com/')}>公众号后台</button>
          <button className="button secondary compact" disabled={busy || Boolean(publishBlock)} onClick={onPublish} title={publishBlock || '发表不可撤回，需另行确认'}><Send size={16} />发表</button>
          <button className="button secondary compact" disabled={busy || !url.trim()} onClick={() => void onPublished()}><CheckCircle2 size={16} />标记已发布</button>
        </div>
      ) : item.status === 'failed' ? (
        <button className="button secondary compact" disabled={busy || retryBlocked || Boolean(publishBlock)} title={publishBlock || (retryBlocked ? '同版本推送结果待确认，请先核对草稿箱' : undefined)} onClick={() => void onRetry()}><RotateCcw size={16} />重推</button>
      ) : item.publishedUrl ? (
        isSafeUrl(item.publishedUrl)
          ? <button className="button ghost compact" onClick={() => onOpen(item.publishedUrl ?? '')}>查看文章</button>
          : <span className="break-all">{item.publishedUrl}</span>
      ) : null}
      <details className="publication-retro" open={hasRetro}>
        <summary><ClipboardList size={16} />发布复盘{hasRetro ? '' : '（目标 / 结果 / 经验）'}</summary>
        <label className="field"><span>目标</span><input name="retroGoal" autoComplete="off" value={retro.goal} maxLength={2000} onChange={(event) => setRetro((current) => ({ ...current, goal: event.target.value }))} placeholder="这篇发出去想达成什么？" /></label>
        <label className="field"><span>结果</span><input name="retroResult" autoComplete="off" value={retro.result} maxLength={2000} onChange={(event) => setRetro((current) => ({ ...current, result: event.target.value }))} placeholder="阅读、涨粉或转化，写下真实数字" /></label>
        <label className="field"><span>经验</span><textarea name="retroLesson" rows={2} value={retro.lesson} maxLength={2000} onChange={(event) => setRetro((current) => ({ ...current, lesson: event.target.value }))} placeholder="下次要保留或改掉什么？" /></label>
        <div className="publish-draft-grid">{([['reads', '阅读次数'], ['shares', '分享次数'], ['followers', '新增关注'], ['conversions', '转化次数']] as const).map(([key, label]) => <label className="field" key={key}><span>{label}（选填）</span><NumberInput min="0" step="1" max="1000000000000" value={retro.metrics[key] ?? ''} onChange={event => setRetro(current => ({ ...current, metrics: { ...current.metrics, [key]: event.target.value === '' ? undefined : Number(event.target.value) } }))} /></label>)}<label className="field"><span>统计截止日期</span><input type="date" value={retro.metrics.cutoff ?? ''} onChange={event => setRetro(current => ({ ...current, metrics: { ...current.metrics, cutoff: event.target.value || undefined } }))} /></label></div>
        <footer>
          <button
            className="button secondary compact"
            disabled={unchanged || savingRetro}
            onClick={() => { setSavingRetro(true); void onSaveRetro(retro).finally(() => setSavingRetro(false)) }}
          >
            {savingRetro ? <LoaderCircle size={16} className="spin" /> : <Save size={16} />}保存复盘
          </button>
          {item.retro?.lesson && (
            <button className="button ghost compact" disabled={!canRemember} title={canRemember ? '把这条经验写入账号记忆' : '这篇文章还没有绑定账号定位'} onClick={() => void onRemember(item.retro?.lesson ?? '')}>
              <Lightbulb size={16} />记为账号经验
            </button>
          )}
        </footer>
      </details>
    </div>
  )
}

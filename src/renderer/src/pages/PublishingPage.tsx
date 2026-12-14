import { NumberInput } from '../components/NumberInput'
import { LocalImageImport } from '../components/LocalImageImport'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { CheckCircle2, ClipboardList, CloudUpload, ExternalLink, FileUp, Images, KeyRound, Lightbulb, LoaderCircle, RotateCcw, Save, ScanSearch, Send, Sparkles, TestTube2, UploadCloud } from 'lucide-react'
import type { AccountProfileSummary, ArticleSummary, ArticleLayout, LayoutThemeInfo, DeliveryCheck, ProviderSummary, Publication, VisualAsset, WechatPublishChannel } from '../../../shared/contracts'
import type { CardGroup } from '../../../shared/publish-cards'
import { automaticDigest } from '../../../shared/publish-digest'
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
import { errorMessage, formatDate, formatTimedDate, isSafeUrl, markdownTitle, sanitizeHtml } from '../lib'
import { useReportWork } from '../active-work'
import { usePublishForm } from '../hooks/usePublishForm'
import { useWorkDraft } from '../hooks/useWorkDraft'
import { availableModels } from '../lib/models'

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
  const [channelOpen, setChannelOpen] = useState(true)
  const [formReloadKey, setFormReloadKey] = useState(0)
  const [importOpen, setImportOpen] = useState(false)
  const [urls, setUrls] = useState<Record<string, string>>({})
  const [check, setCheck] = useState<DeliveryCheck>()
  const [checking, setChecking] = useState(false)
  /** 渲染级检测（阶段四）：真实浏览器测量溢出/叠字；推送前主进程还会自动再跑一遍 */
  const [renderResult, setRenderResult] = useState<{ layoutId: string; issues: Array<{ rule: string; message: string; hint?: string }> }>()
  const [renderChecking, setRenderChecking] = useState(false)
  const [providers, setProviders] = useState<ProviderSummary[]>([])
  const [generatingDigest, setGeneratingDigest] = useState(false)
  useEffect(() => { void window.moliu.layouts.themes().then(setThemes).catch(() => undefined) }, [])
  useEffect(() => { void window.moliu.providers.list().then(setProviders).catch(() => undefined) }, [])
  const generateDigest = async (): Promise<void> => {
    if (!article || generatingDigest) return
    const firstModel = availableModels(providers)[0]
    if (!firstModel) { showToast({ type: 'warning', message: '请先在「模型配置」中配置可用文本模型' }); return }
    setGeneratingDigest(true)
    try {
      const result = await window.moliu.articles.generateTitles({
        articleId: article.id,
        providerId: firstModel.provider.id,
        model: firstModel.model.modelId
      })
      if (result.digest && update({ digest: result.digest })) {
        showToast({ type: 'success', message: '已生成公众号摘要' })
      }
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    } finally {
      setGeneratingDigest(false)
    }
  }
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
  const { layout: selectedLayout, error: layoutError } = layouts && !requireLayoutChoice ? resolvePublishLayout(layouts, {
    articleId: focusArticleId, layoutId: focusLayoutId, articleVersionId: focusArticleVersionId
  }) : {}
  const layoutId = selectedLayout?.id ?? ''
  const sourceWarnings = selectedLayout?.layoutConfigSnapshot?.structure?.warnings
  const checkMessage = checking ? '正在检查交付内容…'
    : !check?.ready ? '请完成上方检查项目。'
      : sourceWarnings?.length ? `可交付，另有 ${sourceWarnings.length} 项排版提醒` : '内容检查通过'
  const renderIssues = renderResult?.layoutId === layoutId ? renderResult.issues : []
  const { article, error: selectionError } = useSelectedArticle(!layouts || layoutError || requireLayoutChoice ? '' : selectedLayout?.articleId ?? focusArticleId ?? '', articles)
  const currentLayout = Boolean(article && selectedLayout && article.currentVersionId === selectedLayout.articleVersionId)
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
  const chooseLayout = (id: string): void => {
    const item = layouts?.find(layout => layout.id === id && layout.platform === 'wechat')
    if (item) onNavigate('publishing', publishLayoutParams(item))
  }
  const coverAssets = (assets.articleId === article?.id ? assets.items : []).filter(asset => asset.kind === 'cover')
  const authorDefault = articles.find(item => item.id === article?.id)?.accountId === currentAccount?.id ? currentAccount?.name ?? '' : ''
  const { form, loaded: formLoaded, error: formError, update, flushForm, reviewDigest } = usePublishForm(article, channel?.appId ?? '', layoutId, authorDefault, formReloadKey)
  // 过期快照只读，避免将旧稿的交付信息误写到当前正文。
  const loaded = formLoaded && (!selectedLayout || currentLayout)
  const draft = useWorkDraft(article?.id ?? '', article?.rawMarkdown ?? '', article?.currentVersionId ?? '')
  const selectedCover = coverAssets.find(item => item.id === form.coverAssetId)
  const publishTitle = form.publishTitle?.trim() || selectedLayout?.title || markdownTitle(article?.rawMarkdown ?? '')
  const channelReady = Boolean(channel?.enabled && channel.hasAppSecret && channel.appId && channel.lastTestStatus === 'success')
  // A previous delivery to a different公众号 must not mark this connection complete.
  const currentPublications = publications.filter(item => item.articleId === article?.id && item.layoutId === layoutId && Boolean(channel?.appId) && item.snapshot?.appId === channel?.appId)
  const unresolvedDrafts = publications.filter(item => item.status === 'unknown' && !item.externalDraftId && !item.resolution?.publishTask)
  const pendingFor = (articleId?: string, versionId?: string, target?: string) => unresolvedDrafts.find(item =>
    item.articleId === articleId && item.articleVersionId === versionId && (!item.snapshot?.appId || item.snapshot.appId === target))
  const pendingDraft = pendingFor(article?.id, selectedLayout?.articleVersionId, channel?.appId)
  const hasDraftInWechat = currentPublications.some(item => item.status === 'draft' || item.status === 'published')
  const hasPublishedLink = currentPublications.some(item => item.status === 'published' && Boolean(item.publishedUrl))
  const currentStep = !channelReady ? 'channel' : !selectedLayout || !check?.ready ? 'prepare' : !hasDraftInWechat ? 'push' : !hasPublishedLink ? 'publish' : 'done'
  const input = { articleId: article?.id ?? '', layoutId, appId: channel?.appId, publishTitle: form.publishTitle?.trim() || undefined, coverAssetId: selectedCover?.id, thumbMediaId: selectedCover ? undefined : form.thumbMediaId.trim() || undefined,
    author: form.author.trim() || undefined, digest: form.digest.trim() || undefined, digestSource: form.digestSource, digestVersionId: form.digestVersionId, contentSourceUrl: form.contentSourceUrl.trim() || undefined }
  useReportWork(article ? { articleId: article.id, title: markdownTitle(article.rawMarkdown), accountId: article.accountId, versionCount: article.versionCount, status: article.status, savedMarkdown: article.rawMarkdown, currentVersionId: article.currentVersionId } : {}, 'publishing')

  const refresh = async (): Promise<void> => {
    const [nextChannel, result, nextLayouts, nextPublications] = await Promise.all([
      window.moliu.publishing.getWechatChannel(), window.moliu.articles.listSummaries({ limit: 30 }), window.moliu.layouts.list(), window.moliu.publishing.list()
    ])
    setLoadError('')
    setChannel(nextChannel); setArticles(result.items); setLayouts(nextLayouts); setPublications(nextPublications)
    setAppId(nextChannel.appId); setEnabled(nextChannel.enabled)
    if (nextChannel.lastTestStatus === 'success') setChannelOpen(false)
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
    if (!loaded || !article || !selectedLayout || !currentLayout) { setChecking(false); return }
    setChecking(true)
    const timer = window.setTimeout(() => {
      void window.moliu.publishing.preflight(input).then(value => { if (alive) setCheck(value) })
        .catch(reason => { if (alive) setCheck({ ready: false, issues: [errorMessage(reason)], localImageCount: 0, title: selectedLayout.title, articleVersionNumber: article.versionCount, appId: channel?.appId ?? '' }) })
        .finally(() => { if (alive) setChecking(false) })
    }, 200)
    return () => { alive = false; window.clearTimeout(timer) }
  }, [loaded, article?.id, article?.currentVersionId, layoutId, channel?.appId, channel?.enabled, form.publishTitle, form.coverAssetId, form.thumbMediaId, form.author, form.digest, form.digestSource, form.digestVersionId, pendingDraft?.id, form.contentSourceUrl, selectedCover?.id, draft.dirty, draft.status])

  const perform = async (operation: () => Promise<void>): Promise<void> => {
    setBusy(true)
    try { await operation() } catch (reason) { await refresh().catch(() => undefined); showToast({ type: 'error', message: errorMessage(reason) }) }
    finally { setBusy(false) }
  }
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
    if (!currentLayout || !check?.ready) throw new Error('排版稿或正文已变化，请重新确认交付预览')
    await draft.flush()
    await flushForm()
    await report(await window.moliu.publishing.pushWechatDraft(input))
  })
  const retry = (publication: Publication) => perform(async () => { await report(await window.moliu.publishing.retry(publication.id)) })
  /** 发表（freepublish）：不可撤回且占用当日次数，HITL 确认先行 */
  const publishNow = (publication: Publication) => {
    if (!window.confirm(`确认把「${publication.title}」从草稿箱发表？\n\n· 发表不可撤回，并占用公众号当日发表次数\n· 发表成功后会自动登记正式链接并解锁阅读统计回填`)) return
    void perform(async () => {
      const result = await window.moliu.publishing.publish({ publicationId: publication.id })
      await refresh()
      showToast({ type: 'success', message: `已发表成功${result.publishedUrl ? `：${result.publishedUrl}` : ''}；阅读统计可稍后在复盘中回填` })
    })
  }
  const checkPublish = (publication: Publication) => perform(async () => {
    const result = await window.moliu.publishing.checkPublish({ publicationId: publication.id })
    await refresh()
    showToast({ type: result.status === 'published' ? 'success' : 'warning', message: result.status === 'published' ? `核对完成：已发表${result.publishedUrl ? ` ${result.publishedUrl}` : ''}` : result.errorMessage ?? '发表仍在公众号侧处理，稍后可再核对' })
  })
  const previewNewsPic = () => perform(async () => {
    if (!article || !onPreviewNewsPic || reviewDigest) return
    await draft.flush()
    await flushForm()
    const group = await window.moliu.publishCards.fromArticleImages(article.id, article.currentVersionId)
    const title = (form.publishTitle?.trim() || (selectedLayout?.articleVersionId === article.currentVersionId ? selectedLayout.title : group.title)).slice(0, 32)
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
    if (id === 'publish-channel') setChannelOpen(true)
    window.requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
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

  return <div className="page publishing-page" hidden={hidden}>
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
    <div className="page-workspace numbered-workflow">
    <nav className="publish-journey workflow-rail" aria-label="公众号交付步骤">
      <button type="button" aria-label="连接公众号" aria-current={currentStep === 'channel' ? 'step' : undefined} className={`publish-journey-step ${currentStep === 'channel' ? 'current' : ''} ${channelReady ? 'complete' : ''}`} onClick={() => focusPublishStep('publish-channel')}>
        <span className="publish-journey-number">1.</span><strong>连接</strong>
      </button>
      <button type="button" aria-label="准备交付" aria-current={currentStep === 'prepare' ? 'step' : undefined} className={`publish-journey-step ${currentStep === 'prepare' ? 'current' : ''} ${selectedLayout && check?.ready ? 'complete' : ''}`} onClick={() => focusPublishStep('publish-preflight')}>
        <span className="publish-journey-number">2.</span><strong>准备</strong>
      </button>
      <button type="button" aria-label="推送草稿箱" aria-current={currentStep === 'push' ? 'step' : undefined} className={`publish-journey-step ${currentStep === 'push' ? 'current' : ''} ${hasDraftInWechat ? 'complete' : ''}`} onClick={() => focusPublishStep('publish-preflight')}>
        <span className="publish-journey-number">3.</span><strong>草稿箱</strong>
      </button>
      <button type="button" aria-label="发布与回填" aria-current={currentStep === 'publish' ? 'step' : undefined} className={`publish-journey-step ${currentStep === 'publish' ? 'current' : ''} ${hasPublishedLink ? 'complete' : ''}`} onClick={() => focusPublishStep('publication-log')}>
        <span className="publish-journey-number">4.</span><strong>回填</strong>
      </button>
    </nav>
    <div className="publication-workspace workflow-content"><div className="publication-main-column">
    <section id="publish-preflight" className="publish-draft">
      <header className="publish-section-head"><div><h3><CloudUpload size={16} />交付预览 <SourceBadge source={form.importSource} /></h3></div></header>
      <div className="publish-draft-grid">
        <label className="field"><span>排版稿</span><Select value={layoutId} disabled={busy || !layouts} onChange={chooseLayout} ariaLabel="排版稿" placeholder="请选择公众号排版稿" detailed options={layoutOptions} /></label>
        <label className="field"><span>发布标题</span><input name="publishTitle" disabled={!loaded || busy} value={form.publishTitle ?? ''} onChange={event => update({ publishTitle: event.target.value })} maxLength={32} placeholder={selectedLayout?.title || '输入公众号标题'} /><small className="micro-copy">留空时使用排版稿标题 · {publishTitle.length}/32 字</small></label>
        <label className="field"><span>封面图片</span><Select value={selectedCover?.id ?? ''} onChange={value => update({ coverAssetId: value, thumbMediaId: '' })} disabled={!loaded || busy} ariaLabel="封面图片" placeholder="选择当前文章的封面" options={coverAssets.map(asset => ({ value: asset.id, label: asset.prompt.slice(0, 40) || '封面图片' }))} /></label>
        <label className="field"><span>作者</span><input name="author" disabled={!loaded || busy} value={form.author} onChange={event => update({ author: event.target.value })} maxLength={100} /></label>
        <label className="field"><span>原文链接（可选）</span><input type="url" name="sourceUrl" disabled={!loaded || busy} value={form.contentSourceUrl} onChange={event => update({ contentSourceUrl: event.target.value })} /></label>
        </div>
      <details className="delivery-extra"><summary>摘要与封面设置{form.digest ? ` · 摘要：${form.digest}` : ''}</summary>
        <label className="field"><span>摘要 {article && <button type="button" className="text-button" disabled={busy || generatingDigest || !loaded || Boolean(form.digest.trim())} title={form.digest.trim() ? '已填写摘要，清空后可生成' : '只生成缺失摘要'} onClick={() => void generateDigest()}><Sparkles size={13} />{generatingDigest ? '生成中…' : 'AI 生成'}</button>}</span><input name="digest" disabled={!loaded || busy || generatingDigest} value={form.digest} onChange={event => update({ digest: event.target.value })} maxLength={120} /></label>
        {article && loaded && <LocalImageImport articleId={article.id} kind="cover" onImported={asset => { setAssets(current => ({ articleId: article.id, items: [...current.items, asset] })); update({ coverAssetId: asset.id, thumbMediaId: '' }) }} />}
        <details className="composer-advanced"><summary>手动填写素材标识</summary><label className="field"><span>封面素材标识</span><input name="thumbMediaId" disabled={!loaded || busy} value={form.thumbMediaId} onChange={event => update({ thumbMediaId: event.target.value, coverAssetId: '' })} /></label></details>
      </details>
      {loaded && reviewDigest && article && <div className="inline-alert" role="alert">
        正文已更新，已保留原摘要「{form.digest}」。请核对后再交付。
        <button className="text-button" disabled={busy} onClick={() => update({ digest: form.digest })}>沿用此摘要</button>
        <button className="text-button" disabled={busy} onClick={() => update({ digest: automaticDigest(article.rawMarkdown), digestSource: 'auto' })}>使用当前正文摘要</button>
      </div>}
      <SourceWarnings key={layoutId} items={sourceWarnings} />
      {loadError ? <p className="inline-alert" role="alert">读取交付信息失败：{loadError} <button className="text-button" onClick={load}>重试</button></p>
        : layoutError ? <p className="inline-alert" role="alert">{layoutError}<button className="text-button" onClick={() => onNavigate('layouts', focusArticleId ? { articleId: focusArticleId } : undefined)}>返回排版</button></p>
        : !layouts ? <p role="status">正在读取排版稿…</p>
        : selectedLayout ? <div className="delivery-preview">
        <div><strong>{publishTitle}</strong><p className="micro-copy">{layoutIdentityLabel(selectedLayout, themes)} · {article && (currentLayout ? `使用当前正文第 ${article.versionCount} 版` : sourceVersion ? `使用正文第 ${sourceVersion} 版` : '使用较早的正文版本')}{check && ` · 推送时上传 ${check.localImageCount} 张本地图片`}</p>
          {article && !currentLayout && <p className="inline-alert" role="status">正文已有第 {article.versionCount} 版，此稿仅可预览，不能推送。请选择新版排版稿或<button className="text-button" onClick={() => onNavigate('layouts', { articleId: article.id })}>重新排版</button>。</p>}
          {selectedCover?.url && <img className="delivery-cover" src={selectedCover.url} alt="将要交付的封面" />}</div>
        <details><summary>查看正文排版</summary><article className="layout-preview-body" dangerouslySetInnerHTML={{ __html: sanitizeHtml(selectedLayout.html).replace(/<h1(\s|>)/gi, '<h2$1').replace(/<\/h1>/gi, '</h2>') }} /></details>
      </div> : <EmptyState icon={Send} title={requireLayoutChoice && layoutOptions.length ? '请先选择要交付的公众号排版稿' : '还没有可交付的排版稿'} actionLabel="去排版" onAction={() => onNavigate('layouts', focusArticleId ? { articleId: focusArticleId } : undefined)} />}
      {formError && <p className="inline-alert">{formError}</p>}
        {check && !check.ready && <ul className="delivery-issues" role="status">{check.issues.map(issue => <li key={issue}>{issue}{article && /封面/.test(issue) && <button className="text-button" onClick={() => onNavigate('visuals', { articleId: article.id })}>去配图选封面</button>}{article && /重新排版|排版稿有/.test(issue) && <button className="text-button" onClick={() => onNavigate('layouts', { articleId: article.id })}>去重新排版</button>}</li>)}</ul>}
        {pendingDraft && <button type="button" className="text-button" onClick={() => focusPublishStep('delivery-' + pendingDraft.id)}>去核对上次推送</button>}
        {renderIssues.length > 0 && <ul className="delivery-issues" role="status">{renderIssues.map(issue => <li key={`${issue.rule}:${issue.message}`}>{issue.message}{issue.hint && <span className="micro-copy">（{issue.hint}）</span>}</li>)}</ul>}
      <footer className="publish-section-foot"><span className="micro-copy">{checkMessage}</span><span style={{ flex: 1 }} />
        <button className="button secondary large" disabled={!selectedLayout || renderChecking || busy} onClick={() => void runRenderCheck()} title="在真实浏览器环境测量横向溢出与行高叠字（推送前主进程也会自动执行）"><ScanSearch size={16} />{renderChecking ? '渲染检测中…' : '渲染检测'}</button>
        <details className="delivery-more-actions" onBlur={(event) => { const next = event.relatedTarget as HTMLElement | null; if (next && !event.currentTarget.contains(next)) event.currentTarget.open = false }} onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); event.currentTarget.open = false; event.currentTarget.querySelector('summary')?.focus() } }}><summary className="button secondary compact">更多操作</summary><div>
          <button className="button ghost compact" disabled={busy || !publishTitle} onClick={() => void copyFields()}>复制发布字段</button>
          <button className="button ghost compact" disabled={busy || !currentLayout} onClick={() => void copyBody('wechat')}>复制图文（带格式）</button>
          <button className="button ghost compact" disabled={busy || !currentLayout} onClick={() => void copyBody('placeholders')}>复制正文，手动插图</button>
          {selectedCover && <a className="button ghost compact" href={selectedCover.url} download={selectedCover.fileName}>下载封面</a>}
          {article && !selectedCover && <button className="button ghost compact" onClick={() => onNavigate('visuals', { articleId: article.id })}>为这篇文章准备封面</button>}
          <button className="button ghost compact" disabled={busy || !loaded || !selectedCover || !channelReady} onClick={() => void uploadCover()}><UploadCloud size={16} />上传封面</button>
          <button className="button ghost compact" disabled={busy || !loaded || reviewDigest || draft.dirty || draft.status !== 'saved' || Boolean(formError) || !onPreviewNewsPic || (!selectedCover && !article?.rawMarkdown.includes('moliu-asset://'))} onClick={event => { const menu = event.currentTarget.closest('details'); if (menu) menu.open = false; void previewNewsPic() }} title="只使用所选封面和已插入正文的图片；进入小绿书工作台确认后再推送"><Images size={16} />预览小绿书</button>
        </div></details>
        <button className="button primary large" disabled={busy || !currentLayout || !loaded || !channelReady || Boolean(pendingDraft) || reviewDigest || !check?.ready || checking || draft.dirty || draft.status !== 'saved' || Boolean(formError)} onClick={() => void push()}>{busy ? <LoaderCircle size={16} className="spin" /> : <CloudUpload size={16} />}{busy ? '正在推送…' : '推送草稿箱'}</button>
      </footer>
    </section>
    <section id="publication-log" className="publication-log"><header className="publish-section-head"><div><h3><Send size={16} />交付记录与复盘</h3></div>
      {/* 草稿箱直达：推送成功后省去"手动开浏览器 → 找到后台"的跳转成本 */}
      <button className="button ghost compact" disabled={busy} onClick={() => { void window.moliu.app.openExternal('https://mp.weixin.qq.com/').then(ok => { if (!ok) showToast({ type: 'error', message: '打开外部链接失败，请手动访问 mp.weixin.qq.com' }) }) }} title="打开微信公众平台后台，核对草稿箱里的排版效果"><ExternalLink size={16} />打开公众号后台</button>
    </header>
      {publications.length ? publications.map(item => <PublicationRow key={item.id} item={item} url={urls[item.id] ?? ''} canRemember={true}
        retryBlocked={Boolean(item.status === 'failed' && pendingFor(item.articleId, item.articleVersionId, item.snapshot?.appId))}
        onUrl={value => setUrls(current => ({ ...current, [item.id]: value }))} onPublished={() => markPublished(item)} onRetry={() => retry(item)} onOpen={openUrl}
        onPublish={() => publishNow(item)} onCheckPublish={() => checkPublish(item)}
        onResolve={(decision, note, remoteId) => perform(async () => { await window.moliu.publishing.resolveUnknown({ id: item.id, decision, note, remoteId: remoteId || undefined, expectedUpdatedAt: item.updatedAt }); await refresh() })}
        onSaveRetro={retro => saveRetro(item, retro)} onRemember={lesson => rememberLesson(item, lesson)} busy={busy} />)
        : <EmptyState icon={Send} title="暂无交付记录" />}
    </section>
    </div>
    <section id="publish-channel" className="publish-channel">
      <header className="publish-section-head"><div><h3><KeyRound size={16} />公众号连接</h3><p>{channelReady ? `当前目标：${channel?.appId}` : '连接验证成功后才能推送；也可以在排版页导出文件。'}</p></div>
        <span className={`status-pill ${channelReady ? 'success' : 'muted'}`}>{channelReady ? '验证通过' : channel?.lastTestStatus === 'failure' ? '验证失败' : channel?.hasAppSecret ? '待验证' : '未配置'}</span>
        <button className="text-button" onClick={() => setChannelOpen(value => !value)}>{channelOpen ? '收起配置' : '修改连接'}</button></header>
      {channelOpen && <>
        <div className="publish-fields">
          <label className="field"><span>AppID</span><input name="appId" disabled={busy} autoComplete="off" placeholder="wx…" value={appId} onChange={event => setAppId(event.target.value)} /></label>
          <label className="field"><span>AppSecret {channel?.hasAppSecret && <em>同一公众号留空保留密钥</em>}</span><input type="password" name="appSecret" disabled={busy} autoComplete="new-password" value={secret} onChange={event => setSecret(event.target.value)} /></label>
          <label className="publish-enabled"><input type="checkbox" disabled={busy} checked={enabled} onChange={event => setEnabled(event.target.checked)} />启用连接</label>
        </div>
        <details className="publish-channel-help"><summary>如何获取连接凭证</summary><p className="micro-copy">在公众号后台「设置与开发 → 基本配置」获取凭证，并将当前公网 IP 加入白名单。</p></details>
        <footer className="publish-section-foot"><span style={{ flex: 1 }} />
          <button className="button secondary" disabled={busy} onClick={() => void test()}><TestTube2 size={16} />测试当前配置</button>
          <button className="button secondary" disabled={busy || !appId.trim()} title={!appId.trim() ? '填写 AppID 后可保存' : undefined} onClick={() => void save()}><Save size={16} />{enabled ? '验证并保存' : '保存并停用'}</button></footer>
      </>}
    </section>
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

function PublicationRow({ item, url, retryBlocked, canRemember, onUrl, onPublished, onRetry, onOpen, onPublish, onCheckPublish, onSaveRetro, onRemember, onResolve, busy }: {
  item: Publication
  url: string
  retryBlocked: boolean
  canRemember: boolean
  onUrl(value: string): void
  onPublished(): Promise<void>
  onRetry(): Promise<void>
  onOpen(url: string): void
  onPublish(): void
  onCheckPublish(): Promise<void>
  onSaveRetro(retro: { goal: string; result: string; lesson: string; metrics?: import('../../../shared/contracts').PublicationMetrics }): Promise<void>
  onResolve(decision: 'received' | 'not-received' | 'unresolved', note: string, remoteId: string): Promise<void>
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
        {item.resolution?.publishTask && <small>发表任务已登记（{formatDate(item.resolution.publishTask.checkedAt)}），等待公众号侧出结果后可点「核对发表结果」</small>}
        {item.resolution && !item.resolution.publishTask && <small>人工核对：{formatDate(item.resolution.checkedAt)} · {item.resolution.note}</small>}
        {item.retryOf && <small>本次重推源自记录 {item.retryOf.slice(0, 8)}</small>}
      </div>
      {item.status === 'unknown' ? <div className="publication-actions">
        {item.resolution?.publishTask && <button className="button secondary compact" disabled={busy} onClick={() => void onCheckPublish()}><RotateCcw size={16} />核对发表结果</button>}
        <button className="button ghost compact" onClick={() => onOpen('https://mp.weixin.qq.com/')}>打开草稿箱核对</button>
        {item.externalDraftId && !item.resolution?.publishTask && <small>发表结果待确认，请到公众号后台核对；请勿重复发表。</small>}
        {!item.externalDraftId && !item.resolution?.publishTask && <><label className="field"><span>核对结果</span><Segmented ariaLabel="核对结果" value={decision} onChange={value => setDecision(value)} options={[{value:'unresolved',label:'仍不确定'},{value:'received',label:'确认已收到'},{value:'not-received',label:'确认未收到，允许重推'}]} /></label>
        <input aria-label="核对说明" value={resolutionNote} onChange={event => setResolutionNote(event.target.value)} placeholder="核对时间、公众号及判断依据" maxLength={2000} />
        {decision === 'received' && <input aria-label="远端草稿标识" value={remoteId} onChange={event => setRemoteId(event.target.value)} placeholder="已收到的草稿标识（选填）" maxLength={200} />}
        <button className="button secondary compact" disabled={busy || !resolutionNote.trim()} onClick={() => void onResolve(decision, resolutionNote, decision === 'received' ? remoteId : '')}>保存核对结果</button></>}
      </div> : item.status === 'draft' ? (
        <div className="publication-actions">
          <input type="url" inputMode="url" name="publishedUrl" autoComplete="off" spellCheck={false} autoCapitalize="off" autoCorrect="off" value={url} onChange={(event) => onUrl(event.target.value)} placeholder="粘贴正式文章链接…" />
          <button className="button ghost compact" onClick={() => onOpen('https://mp.weixin.qq.com/')}>公众号后台</button>
          <button className="button secondary compact" disabled={busy} onClick={onPublish} title="通过 freepublish 接口直接发表这篇草稿：不可撤回，成功后自动登记链接并解锁阅读统计回填"><Send size={16} />发表</button>
          <button className="button secondary compact" disabled={busy || !url.trim()} onClick={() => void onPublished()}><CheckCircle2 size={16} />标记已发布</button>
        </div>
      ) : item.status === 'failed' ? (
        <button className="button secondary compact" disabled={busy || retryBlocked} title={retryBlocked ? '同版本推送结果待确认，请先核对草稿箱' : undefined} onClick={() => void onRetry()}><RotateCcw size={16} />重推</button>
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

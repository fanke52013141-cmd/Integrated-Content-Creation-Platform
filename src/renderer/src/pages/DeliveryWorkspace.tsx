import { useEffect, useId, useRef, useState, type ComponentProps } from 'react'
import type { ArticleSummary, ProviderSummary, WechatPublishChannel } from '../../../shared/contracts'
import { CARD_IMPORT_IMAGE_MAX_BYTES, CARD_IMPORT_TOTAL_MAX_BYTES, createCardGroup, orderedCardPages, PUBLISH_VIEWS, type CardAngle, type CardArticleMode, type CardGroup, type CardPage, type CardPlatform, type CardPublishForm, type PublishView } from '../../../shared/publish-cards'
import { PageHeader } from '../components/PageHeader'
import { ArticlePicker } from '../components/ArticlePicker'
import { assertReadableImage, CardEditor, CardPreview } from '../components/publishing/CardEditor'
import { CardDeliveryPanel } from '../components/publishing/CardDeliveryPanel'
import { useConfirm } from '../components/useConfirm'
import { errorMessage } from '../lib'
import { availableModels } from '../lib/models'
import { PublishingPage } from './PublishingPage'
import './delivery-workspace.css'

type Props = ComponentProps<typeof PublishingPage>
type CardFocusProps = { focusCardBuilder?: boolean }
export function DeliveryWorkspace({ view, focusCardBuilder, ...props }: Props & CardFocusProps & { view: PublishView }): React.JSX.Element {
  const [pendingPreview, setPendingPreview] = useState<CardGroup>()
  const [lastCardView, setLastCardView] = useState<CardPlatform | undefined>(view === 'wechat' ? undefined : view)
  useEffect(() => { if (view !== 'wechat') setLastCardView(view) }, [view])
  const cardPlatform = view === 'wechat' ? lastCardView : view
  // 发布形式只切换工作台，不改变已选中的公众号排版快照。
  const layoutParams = {
    ...(props.requireLayoutChoice ? { chooseLayout: '1' } : {}),
    ...(props.focusArticleId !== undefined ? { articleId: props.focusArticleId } : {}),
    ...(props.focusLayoutId !== undefined ? { layoutId: props.focusLayoutId } : {}),
    ...(props.focusArticleVersionId !== undefined ? { articleVersionId: props.focusArticleVersionId } : {})
  }
  const platformTabs = <div className="workspace-tabs" role="group" aria-label="发布形式">
    {PUBLISH_VIEWS.map(item => <button key={item.id} type="button" aria-pressed={view === item.id}
      onClick={event => {
        if (view === item.id) return
        event.currentTarget.closest('.content')?.scrollTo({ top: 0, left: 0 })
        props.onNavigate('publishing', {
          ...layoutParams,
          platform: item.id
        })
      }}>{item.label}</button>)}
  </div>
  return <>
    <PublishingPage {...props} platformTabs={platformTabs} hidden={view !== 'wechat'} onPreviewNewsPic={group => {
      setPendingPreview(group)
      props.onNavigate('publishing', { ...layoutParams, ...(group.source ? { articleId: group.source.articleId } : {}), platform: 'wechat-newspic' })
    }} />
    {cardPlatform && <CardWorkspace {...props} focusCardBuilder={focusCardBuilder} pendingPreview={pendingPreview} clearPreview={() => setPendingPreview(undefined)} platformTabs={platformTabs} platform={cardPlatform} hidden={view === 'wechat'} />}
  </>
}

function CardWorkspace({ focusArticleId, focusCardBuilder, showToast, platform, hidden, platformTabs, pendingPreview, clearPreview }: Props & CardFocusProps & {
  platform: CardPlatform; pendingPreview?: CardGroup; clearPreview(): void
}): React.JSX.Element {
  const [group, setGroup] = useState<CardGroup>(() => createCardGroup())
  const [groups, setGroups] = useState<CardGroup[]>([])
  const [article, setArticle] = useState<ArticleSummary | null>(null)
  const [sourceArticle, setSourceArticle] = useState<ArticleSummary | null>(null)
  const [articleId, setArticleId] = useState(focusArticleId ?? '')
  const [providers, setProviders] = useState<ProviderSummary[]>([])
  const [modelIndex, setModelIndex] = useState(0)
  const [channel, setChannel] = useState<WechatPublishChannel>()
  const [articleMode, setArticleMode] = useState<CardArticleMode>('original')
  const [sourceStatusLoaded, setSourceStatusLoaded] = useState(false)
  const [historicalSource, setHistoricalSource] = useState<{ versionId: string; versionNumber: number; title?: string }>()
  const [angle, setAngle] = useState<CardAngle>('tutorial')
  const [customAngle, setCustomAngle] = useState('')
  const [importText, setImportText] = useState('')
  const [showImport, setShowImport] = useState(false)
  const [editingCards, setEditingCards] = useState(false)
  const [fieldsText, setFieldsText] = useState('')
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [activeAction, setActiveAction] = useState<'build' | 'export' | 'push'>()
  const [buildError, setBuildError] = useState('')
  const [articleLookup, setArticleLookup] = useState<'loading' | 'missing' | 'idle'>('idle')
  const previewHeading = useRef<HTMLHeadingElement>(null)
  const builderHeading = useRef<HTMLHeadingElement>(null)
  const hintId = useId()
  useEffect(() => {
    if (focusCardBuilder && !hidden) builderHeading.current?.focus({ preventScroll: true })
  }, [focusCardBuilder, focusArticleId, hidden])
  const api = window.moliu.publishCards
  const { confirm, ConfirmPortal } = useConfirm()
  const models = availableModels(providers)
  const sourceStale = Boolean(group.source && sourceStatusLoaded && (!sourceArticle || group.source.versionId !== sourceArticle.currentVersionId))
  const sourceCanPush = !group.source || (sourceStatusLoaded && !sourceStale && !sourceArticle?.hasWorkDraft)

  useEffect(() => {
    let active = true
    void window.moliu.publishCards.list().then(items => {
      if (!active) return
      setGroups(items)
      const recent = focusArticleId ? items.find(item => item.source?.articleId === focusArticleId) : items[0]
      if (recent) setGroup(current => current.updatedAt || current.pages.length || current.title ? current : recent)
    }).catch(error => {
      if (active) showToast({ type: 'error', message: errorMessage(error) })
    })
    void window.moliu.providers.list().then(items => { if (active) setProviders(items) }).catch(() => undefined)
    void window.moliu.publishing.getWechatChannel().then(value => { if (active) setChannel(value) }).catch(() => undefined)
    return () => { active = false }
  }, [focusArticleId, showToast])

  useEffect(() => { if (focusArticleId) setArticleId(focusArticleId) }, [focusArticleId])
  useEffect(() => {
    let active = true
    setArticle(null)
    setArticleLookup(articleId ? 'loading' : 'idle')
    if (articleId) void window.moliu.articles.getSummary(articleId).then(value => {
      if (active) { setArticle(value); setArticleLookup(value ? 'idle' : 'missing') }
    }).catch(() => { if (active) setArticleLookup('missing') })
    return () => { active = false }
  }, [articleId, showToast])
  useEffect(() => {
    let active = true
    setSourceArticle(null)
    setSourceStatusLoaded(false)
    const id = group.source?.articleId
    if (id) void window.moliu.articles.getSummary(id).then(value => { if (active) { setSourceArticle(value); setSourceStatusLoaded(true) } })
      .catch(error => { if (active) { setSourceStatusLoaded(true); showToast({ type: 'error', message: errorMessage(error) }) } })
    return () => { active = false }
  }, [group.source?.articleId, group.source?.versionId, platform, showToast])

  useEffect(() => {
    let active = true
    setHistoricalSource(undefined)
    const { articleId, versionId } = group.source ?? {}
    if (sourceStale && articleId && versionId && sourceArticle) void window.moliu.articles.get(articleId).then(record => {
      const version = record?.versions.find(item => item.id === versionId)
      if (active && version) setHistoricalSource({ versionId, versionNumber: version.versionNumber, title: version.rawMarkdown.match(/^#\s+(.+)$/m)?.[1] })
    }).catch(() => undefined)
    return () => { active = false }
  }, [group.source?.articleId, group.source?.versionId, sourceStale, sourceArticle?.id])

  useEffect(() => {
    if (platform === 'wechat-newspic') void window.moliu.publishing.getWechatChannel().then(setChannel).catch(() => undefined)
  }, [platform])

  function accept(saved: CardGroup): void {
    setGroup(saved)
    setGroups(items => [saved, ...items.filter(item => item.id !== saved.id)])
    setDirty(false)
  }

  function edit(update: (current: CardGroup) => CardGroup): void {
    setGroup(update)
    setDirty(true)
  }

  async function run(action: () => Promise<void>, kind?: 'build' | 'export' | 'push'): Promise<void> {
    setBusy(true)
    setActiveAction(kind)
    if (kind === 'build') setBuildError('')
    try { await action() }
    catch (error) {
      const message = errorMessage(error)
      if (kind === 'build') setBuildError(message.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, ''))
      else showToast({ type: 'error', message })
    }
    finally { setBusy(false); setActiveAction(undefined) }
  }

  async function replace(next: () => CardGroup | Promise<CardGroup | null>, building = false): Promise<void> {
    if (dirty && !await confirm({ title: '切换卡片组', message: '当前卡片组有未保存的修改。是否放弃修改并切换？', confirmLabel: '放弃并切换' })) return
    await run(async () => {
      const value = await next()
      if (!value) return
      setGroup(value)
      setDirty(!value.updatedAt && (value.pages.length > 0 || Boolean(value.title)))
      if (building) requestAnimationFrame(() => previewHeading.current?.focus())
    }, building ? 'build' : undefined)
  }

  const openedPreview = useRef('')
  useEffect(() => {
    if (!pendingPreview || hidden || platform !== 'wechat-newspic' || busy || openedPreview.current === pendingPreview.id) return
    openedPreview.current = pendingPreview.id
    clearPreview()
    void replace(() => pendingPreview)
  }, [pendingPreview, hidden, platform, busy])

  async function createFromArticle(selectedArticle: ArticleSummary | null): Promise<void> {
    if (!selectedArticle || selectedArticle.hasWorkDraft) return
    const make = async (): Promise<CardGroup> => {
      const { id, currentVersionId } = selectedArticle
      if (articleMode === 'original') return api.paginateArticle(id, currentVersionId)
      if (articleMode === 'images') return api.fromArticleImages(id, currentVersionId)
      return generateSummary(selectedArticle)
    }
    await replace(make, true)
  }

  function generateSummary(selectedArticle: ArticleSummary): Promise<CardGroup> {
    const model = models[modelIndex]
    if (!model) throw new Error('请先配置可用的文本模型')
    return api.generate({
      articleId: selectedArticle.id, versionId: selectedArticle.currentVersionId,
      providerId: model.provider.id, model: model.model.modelId, angle, customAngle
    })
  }

  async function fillFields(): Promise<void> {
    if (!sourceArticle || !sourceCanPush) return
    await run(async () => {
      const generated = (await generateSummary(sourceArticle)).forms[platform]
      edit(current => {
        const form = current.forms[platform]
        return { ...current, forms: { ...current.forms, [platform]: {
          ...form, title: form.title || generated.title, body: form.body || generated.body,
          topics: form.topics || generated.topics, digest: form.digest || generated.digest
        } } }
      })
    })
  }

  async function detachHistoricalCopy(): Promise<void> {
    if (!group.source || !sourceStale || !group.pages.length) return
    if (group.deliveries.some(item => item.status === 'unknown')) {
      showToast({ type: 'warning', message: '历史组含待核对推送，请先核对草稿箱结果' })
      return
    }
    if (!await confirm({
      title: '复制为独立历史组',
      message: '原组及其交付记录不变。副本会保留当前所见内容，但不再跟随文章版本；仅在你确认这版旧内容仍适合发布时使用。',
      confirmLabel: '确认复制旧内容'
    })) return
    await run(async () => {
      const original = await persist()
      // Always preserve the source group and its delivery history. Only the new copy is detached.
      const { source: _source, ...independent } = original
      accept(await api.save({
        ...independent, id: crypto.randomUUID(), updatedAt: '',
        title: `${original.title.slice(0, 145)}（独立历史组）`, deliveries: []
      }))
      showToast({ type: 'success', message: '已保存独立历史组，原卡片组未删除' })
    })
  }

  async function persist(): Promise<CardGroup> {
    if (!dirty && group.updatedAt) return group
    const saved = await api.save(group)
    accept(saved)
    return saved
  }

  async function deliver(action: 'export' | 'push'): Promise<void> {
    if (action === 'push' && !await confirm({
      title: '推送小绿书草稿',
      message: `将「${group.forms[platform].title.trim()}」的 ${orderedCardPages(group, platform).length} 张图片按预览顺序推送到公众号 ${channel?.appId} 的草稿箱，首张为封面。不会直接发表。`,
      confirmLabel: '确认推送'
    })) return
    await run(async () => {
      const saved = await persist()
      try {
        const result = await api.deliver({ id: saved.id, updatedAt: saved.updatedAt, platform, action, appId: channel?.appId })
        if (result) {
          accept(result)
          showToast({ type: 'success', message: action === 'push' ? '小绿书已推送草稿箱' : '发布包已导出' })
        }
      } catch (error) {
        const latest = (await api.list().catch(() => [])).find(item => item.id === saved.id)
        if (latest) accept(latest)
        if (saved.source) {
          setSourceStatusLoaded(false)
          try {
            setSourceArticle(await window.moliu.articles.getSummary(saved.source.articleId))
          } catch {
            setSourceArticle(null)
          } finally {
            setSourceStatusLoaded(true)
          }
        }
        throw error
      }
    }, action)
  }

  function importFields(): void {
    void run(async () => {
      const fields: unknown = JSON.parse(fieldsText)
      if (!fields || typeof fields !== 'object' || Array.isArray(fields)) throw new Error('请输入包含发布字段的 JSON 对象')
      const incoming = fields as Partial<CardPublishForm>
      const keys = ['title', 'body', 'topics', 'digest'] as const
      const valid = keys.filter(key => typeof incoming[key] === 'string' && incoming[key]?.trim())
      if (!valid.length) throw new Error('需要提供标题、正文、话题或摘要中的至少一项')
      const existing = group.forms[platform]
      const conflict = valid.some(key => Boolean(existing[key]) && existing[key] !== incoming[key])
      if (conflict && !await confirm({ title: '采用外部发布字段', message: '导入内容与现有字段有冲突。是否采用导入文件中的对应字段？', confirmLabel: '采用导入字段' })) return
      edit(current => {
        const form = { ...current.forms[platform] }
        for (const key of valid) form[key] = incoming[key]!
        return { ...current, forms: { ...current.forms, [platform]: form } }
      })
      setFieldsText('')
    })
  }

  function addImages(files: File[]): void {
    void run(async () => {
      if (files.length + group.pages.length > 20) throw new Error('卡片组最多可包含 20 张图片')
      if (files.some(file => !['image/png', 'image/jpeg'].includes(file.type) || !file.size || file.size > CARD_IMPORT_IMAGE_MAX_BYTES)) throw new Error('请选择 10MB 以内的 PNG 或 JPEG 图片')
      const existingBytes = group.pages.reduce((total, page) => total + Math.ceil((page.image?.split(',')[1]?.length ?? 0) * 3 / 4), 0)
      if (existingBytes + files.reduce((total, file) => total + file.size, 0) > CARD_IMPORT_TOTAL_MAX_BYTES) throw new Error('整组图片超过 32MB，请分批制作')
      await Promise.all(files.map(assertReadableImage))
      const pages = await Promise.all(files.map(async file => {
        const image = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('图片读取失败'))
          reader.onerror = () => reject(reader.error ?? new Error('图片读取失败'))
          reader.readAsDataURL(file)
        })
        return { id: crypto.randomUUID(), type: 'image' as const, title: '', text: '', image }
      }))
      edit(current => ({ ...current, pages: [...current.pages, ...pages] }))
    })
  }

  const modeBlocker = articleMode === 'summary' && !models[modelIndex] ? '请先在模型设置添加可用的文本模型。'
    : articleMode === 'summary' && angle === 'custom' && !customAngle.trim() ? '请填写自定义切入点。' : ''
  const builderBlocker = articleLookup === 'loading' ? '正在读取文章…'
    : articleLookup === 'missing' ? '这篇文章无法读取，请重新选择。'
    : !article ? '请先选择一篇文章。'
    : article.hasWorkDraft ? '文章有未保存的修改，请回写稿页保存后再制作。'
    : modeBlocker
  const canMake = !builderBlocker
  const canPush = platform === 'wechat-newspic' && channel?.enabled && channel.hasAppSecret && channel.lastTestStatus === 'success'
  const isXiaohongshu = platform === 'xiaohongshu'
  const previewPages = orderedCardPages(group, platform)
  const previewSourceVersion = historicalSource?.versionId === group.source?.versionId ? historicalSource : undefined
  const sourceName = previewSourceVersion?.title || sourceArticle?.title
  const sourceVersionLabel = previewSourceVersion ? '第 ' + previewSourceVersion.versionNumber + ' 版'
    : sourceStale ? '历史版本' : sourceArticle && sourceStatusLoaded && group.source?.versionId === sourceArticle.currentVersionId ? '第 ' + sourceArticle.versionCount + ' 版' : '版本读取中'
  const showingOtherArticle = Boolean(articleId && group.source && articleId !== group.source.articleId)
  const unresolved = platform === 'wechat-newspic' && group.deliveries.some(item =>
    item.platform === platform && item.status === 'unknown' && item.appId === channel?.appId)

  function updatePages(pages: CardPage[]): void {
    edit(current => {
      const activeIds = new Set(pages.map(page => page.id))
      const forms = { ...current.forms }
      for (const key of ['xiaohongshu', 'wechat-newspic'] as const) {
        const form = forms[key]
        if (form.pageIds) forms[key] = { ...form, pageIds: form.pageIds.filter(id => activeIds.has(id)) }
      }
      return { ...current, pages, forms }
    })
  }

  return <div className="page card-workspace" hidden={hidden}>
    <PageHeader title="发布管理" tabs={platformTabs} actions={<button className="button primary" disabled={busy || !dirty}
      onClick={() => void run(async () => { await persist(); showToast({ type: 'success', message: '卡片组已保存' }) })}>保存卡片组</button>} />
    <div className="card-workspace-toolbar">
    <div className="card-workspace-tools">
      <label className="field card-workspace-picker"><span>卡片组</span><select value={group.updatedAt ? group.id : ''} disabled={busy} onChange={event => {
        const chosen = groups.find(item => item.id === event.target.value)
        if (chosen) void replace(() => chosen)
      }}><option value="">新卡片组</option>{groups.map(item => <option key={item.id} value={item.id}>{item.title || '未命名卡片组'}</option>)}</select></label>
      <button className="button secondary" disabled={busy} onClick={() => void replace(createCardGroup)}>手动新建</button>
      <button className="button secondary" disabled={busy} aria-expanded={showImport} onClick={() => setShowImport(value => !value)}>导入素材</button>
      {group.pages.length > 0 && <>
        <button className="button ghost" disabled={busy} onClick={() => void replace(() => ({
          ...group, id: crypto.randomUUID(), updatedAt: '', title: group.title ? `${group.title}（副本）`.slice(0, 120) : '', deliveries: []
        }))}>复制卡片组</button>
        <button className="button ghost" disabled={busy} onClick={() => void run(async () => { await api.exportEditable(await persist()) })}>导出可编辑数据</button>
      </>}
      {dirty && <span role="status">有未保存修改</span>}
      {platform === 'wechat-newspic' && <span>{canPush ? `目标公众号 ${channel.appId}` : '验证公众号连接后即可推送草稿'}</span>}
    </div>
    {showImport && <div className="card-workspace-tools card-import-tools">
      <button className="button secondary" disabled={busy} onClick={() => void replace(() => api.importPackage())}>导入发布包</button>
      <label className="field"><span>导入现成图片</span><input type="file" multiple accept="image/png,image/jpeg" disabled={busy} onChange={event => {
        const files = Array.from(event.currentTarget.files ?? [])
        event.currentTarget.value = ''
        if (files.length) addImages(files)
      }} /></label>
      <label className="field"><span>选择卡片组 JSON</span><input type="file" accept=".json" disabled={busy} onChange={event => {
        const file = event.currentTarget.files?.[0]
        if (file && file.size <= 64_000_000) void replace(async () => api.previewImport(await file.text()))
        else if (file) showToast({ type: 'warning', message: '卡片组文件超过导入上限' })
        event.currentTarget.value = ''
      }} /></label>
      <label className="field"><span>粘贴 JSON</span><textarea value={importText} onChange={event => setImportText(event.target.value)} disabled={busy} /></label>
      <button className="button secondary" disabled={busy || !importText.trim()} onClick={() => void replace(() => api.previewImport(importText))}>预览导入</button>
    </div>}
    <section className="card-workspace-disclosure card-article-builder" aria-label="从文章制作多页图文">
      <div className="card-article-builder-intro"><h2 ref={builderHeading} tabIndex={-1}>从文章制作多页图文</h2><p>不修改原文，也不自动发布。</p></div>
      <div className="card-article-layout">
        <div className="field card-workspace-source"><span>1. 来源文章</span><ArticlePicker value={articleId} disabled={busy} onChange={value => { setArticle(value === articleId ? article : null); setArticleId(value); setBuildError('') }} /></div>
        <fieldset className="card-article-choices">
          <legend>2. 选择制作方式</legend>
          <div className="card-article-modes" role="radiogroup" aria-label="制作方式">
          {([
            ['original', '原文分页', '按正文顺序分页，不调用 AI；正文图片保留文字占位。'],
            ['summary', 'AI 提炼要点', '按指定角度改写，适合短图文；不会自动配图。'],
            ['images', '已有配图', '以已采用的封面和正文图片制作，不重新生图。']
          ] as const).map(([value, title, desc]) => (
            <label key={value} className="card-article-mode">
              <input type="radio" name="card-article-mode" value={value} checked={articleMode === value} disabled={busy} onChange={() => { setArticleMode(value); setBuildError('') }} />
              <span><strong>{title}</strong><small>{desc}</small></span>
            </label>
          ))}
          </div>
        </fieldset>
        {articleMode === 'summary' && <div className="card-workspace-tools card-article-settings">
          <label className="field"><span>切入点</span><select value={angle} disabled={busy} onChange={event => setAngle(event.target.value as CardAngle)}>
            <option value="update">更新速读</option><option value="tutorial">工具实操</option><option value="comparison">工具对比</option><option value="custom">自定义</option>
          </select></label>
          {angle === 'custom' && <label className="field"><span>自定义切入点</span><input aria-label="自定义切入点" value={customAngle} onChange={event => setCustomAngle(event.target.value)} disabled={busy} maxLength={500} /></label>}
          <label className="field"><span>生成模型</span><select value={modelIndex} disabled={busy} onChange={event => setModelIndex(Number(event.target.value))}>
            {!models.length && <option value="0">暂无可用模型</option>}
            {models.map(({ provider, model }, index) => <option key={`${provider.id}:${model.modelId}`} value={index}>{model.displayName}</option>)}
          </select></label>
          <small>最多 20,000 字符，超限请分篇，不会截断。</small>
        </div>}
      </div>
      <footer className="card-article-submit">
        <span id={hintId} aria-live="polite">{activeAction === 'build'
          ? (articleMode === 'summary' ? '正在提炼要点，请稍候…' : '正在制作图文…')
          : builderBlocker || '制作后请检查卡片内容和顺序。'}</span>
        <button className="button primary" aria-describedby={hintId} disabled={busy || !canMake} onClick={() => void createFromArticle(article)}>制作图文</button>
      </footer>
      {buildError && <p className="card-article-error" role="alert">{buildError}</p>}
    </section>
    {sourceStale && <section className="card-article-stale" aria-label="来源版本提醒">
      <div role="status"><strong>来源文章已更新或不可用。</strong><p>旧组可以编辑、导出，但不能作为当前版本推送。重新制作将使用上方选择的方式。</p></div>
      <div className="card-article-stale-actions">
        <button className="button secondary compact" disabled={busy || !sourceArticle || sourceArticle.hasWorkDraft || Boolean(modeBlocker)} onClick={() => void createFromArticle(sourceArticle)}>用新版重新制作</button>
        <button className="button ghost compact" disabled={busy || !group.pages.length} onClick={() => void detachHistoricalCopy()}>复制为独立历史组</button>
      </div>
    </section>}
    </div>
    <div className="card-workspace-columns">
    <div className="card-workspace-editor-column">
    <section className="xiaohongshu-gallery" aria-label={isXiaohongshu ? '小红书图片预览' : '小绿书图片预览'}>
      <header className="xiaohongshu-gallery-head">
        <h2 ref={previewHeading} tabIndex={-1}>{isXiaohongshu ? '笔记图片' : '小绿书预览'} {previewPages.length > 0 && <small>{previewPages.length} 张</small>}</h2>
        <button type="button" className="button secondary compact" aria-expanded={editingCards}
          onClick={() => setEditingCards(value => !value)}>{editingCards ? '收起卡片编辑' : '编辑卡片'}</button>
      </header>
      {group.pages.length > 0 && <p className="card-preview-source">
        <strong title={group.title}>{group.title || '未命名卡片组'}</strong>
        {group.source ? <span title={sourceName}>{sourceName || '来源文章'} · {sourceVersionLabel}</span> : <span>独立卡片组</span>}
        {showingOtherArticle && <span className="card-preview-source-note">当前预览仍是原卡片组，上方所选文章只用于下次制作。</span>}
      </p>}
      {previewPages.length ? <ol className="xiaohongshu-gallery-grid">
        {previewPages.map((page, index) => <li key={page.id}>
          <figure>
            <CardPreview page={page} />
            <figcaption>{index === 0 ? (isXiaohongshu ? '首图' : '第 1 张 · 封面') : `第 ${index + 1} 张`}</figcaption>
          </figure>
        </li>)}
      </ol> : <div className="xiaohongshu-gallery-empty">
        <p>{group.pages.length ? '请在发布设置中选择要交付的图片。' : '暂无图文卡片'}</p>
        {!group.pages.length && <button type="button" className="button secondary compact"
          onClick={() => builderHeading.current?.focus()}>返回制作区</button>}
      </div>}
    </section>
    {editingCards && <>
    <div className="card-workspace-tools">
      <label className="field"><span>组名</span><input value={group.title} disabled={busy} maxLength={120} onChange={event => edit(current => ({ ...current, title: event.target.value }))} /></label>
    </div>
    <CardEditor key={group.id} pages={group.pages} disabled={busy} onChange={updatePages} />
    </>}
    </div>
    <aside className="card-workspace-delivery-column" aria-label="发布设置">
    {(activeAction === 'export' || activeAction === 'push') && <p className="card-delivery-progress" role="status">{activeAction === 'export' ? '正在准备导出组图…' : '正在推送到草稿箱…'}</p>}
    {unresolved && <p role="alert" className="inline-alert">上次推送结果待核对。请在下方交付记录中确认草稿箱结果。</p>}
    <CardDeliveryPanel platform={platform} group={group} form={group.forms[platform]} busy={busy}
      onChange={form => edit(current => ({ ...current, forms: { ...current.forms, [platform]: form } }))}
      onExport={() => void deliver('export')} onPush={canPush && sourceCanPush && !unresolved ? () => void deliver('push') : undefined}
      onCopy={(text, label) => void run(async () => {
        await navigator.clipboard.writeText(text)
        showToast({ type: 'success', message: label })
      })}
      onOpenCreator={() => void window.moliu.app.openExternal(platform === 'xiaohongshu' ? 'https://creator.xiaohongshu.com/' : 'https://mp.weixin.qq.com/')}
      onUpdateDelivery={(deliveryId, status, value) => void run(async () => {
        const saved = await persist()
        accept(await api.resolve({ id: saved.id, deliveryId, status, referenceOrUrl: value }))
      })} />
    <details className="card-workspace-disclosure card-workspace-fields">
      <summary>导入或补齐发布字段</summary>
      <div className="card-workspace-tools">
      <label>发布字段 JSON <textarea disabled={busy} value={fieldsText} onChange={event => setFieldsText(event.target.value)} placeholder='{"title":"标题","body":"正文","topics":"话题","digest":"摘要"}' /></label>
      <button className="button secondary" disabled={busy || !fieldsText.trim()} onClick={importFields}>导入发布字段</button>
      <button className="button secondary" disabled={busy || !sourceArticle || !sourceCanPush || !models.length} onClick={() => void fillFields()}>AI 补齐缺失字段</button>
      </div>
    </details>
    </aside>
    </div>
    {ConfirmPortal}
  </div>
}

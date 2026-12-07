import { useEffect, useMemo, useState, type ComponentProps } from 'react'
import type { ArticleSummary, ProviderSummary, WechatPublishChannel } from '../../../shared/contracts'
import { createCardGroup, orderedCardPages, PUBLISH_VIEWS, type CardAngle, type CardGroup, type CardPage, type CardPlatform, type CardPublishForm, type PublishView } from '../../../shared/publish-cards'
import { cardStepNumberAt } from '../../../shared/publish-card-template'
import { PageHeader } from '../components/PageHeader'
import { CardEditor, CardPreview } from '../components/publishing/CardEditor'
import { CardDeliveryPanel } from '../components/publishing/CardDeliveryPanel'
import { useConfirm } from '../components/useConfirm'
import { errorMessage } from '../lib'
import { availableModels, decodeModelTarget, encodeModelTarget, useModelTarget } from '../lib/models'
import { PublishingPage } from './PublishingPage'
import './delivery-workspace.css'

type Props = ComponentProps<typeof PublishingPage>
export function DeliveryWorkspace({ view, ...props }: Props & { view: PublishView }): React.JSX.Element {
  const [lastCardView, setLastCardView] = useState<CardPlatform | undefined>(view === 'wechat' ? undefined : view)
  useEffect(() => { if (view !== 'wechat') setLastCardView(view) }, [view])
  const cardPlatform = view === 'wechat' ? lastCardView : view
  const platformTabs = <div className="workspace-tabs" role="group" aria-label="发布形式">
    {PUBLISH_VIEWS.map(item => <button key={item.id} type="button" aria-pressed={view === item.id}
      onClick={event => {
        if (view === item.id) return
        event.currentTarget.closest('.content')?.scrollTo({ top: 0, left: 0 })
        props.onNavigate('publishing', {
          ...(props.focusArticleId ? { articleId: props.focusArticleId } : {}),
          platform: item.id
        })
      }}>{item.label}</button>)}
  </div>
  return <>
    <PublishingPage {...props} platformTabs={platformTabs} hidden={view !== 'wechat'} />
    {cardPlatform && <CardWorkspace {...props} platformTabs={platformTabs} platform={cardPlatform} hidden={view === 'wechat'} />}
  </>
}

function CardWorkspace({ focusArticleId, showToast, platform, hidden, platformTabs }: Props & { platform: CardPlatform }): React.JSX.Element {
  const [group, setGroup] = useState<CardGroup>(() => createCardGroup())
  const [groups, setGroups] = useState<CardGroup[]>([])
  const [articles, setArticles] = useState<ArticleSummary[]>([])
  const [articleId, setArticleId] = useState(focusArticleId ?? '')
  const [providers, setProviders] = useState<ProviderSummary[]>([])
  const [channel, setChannel] = useState<WechatPublishChannel>()
  const [angle, setAngle] = useState<CardAngle>('tutorial')
  const [customAngle, setCustomAngle] = useState('')
  const [importText, setImportText] = useState('')
  const [editingCards, setEditingCards] = useState(false)
  const [fieldsText, setFieldsText] = useState('')
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const api = window.moliu.publishCards
  const { confirm, ConfirmPortal } = useConfirm()
  const models = useMemo(() => availableModels(providers), [providers])
  const [modelTarget, setModelTarget] = useModelTarget(models, 'moliu:stage-model:publish-cards', 'publish-cards.generate')
  const selectedModel = (() => {
    const decoded = decodeModelTarget(modelTarget)
    if (decoded) {
      const matched = models.find(({ provider, model }) => provider.id === decoded.providerId && model.modelId === decoded.modelId)
      if (matched) return matched
    }
    return models[0]
  })()
  const sourceArticle = articles.find(item => item.id === group.source?.articleId)
  const sourceStale = Boolean(group.source && sourceArticle && group.source.versionId !== sourceArticle.currentVersionId)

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
    void window.moliu.articles.listSummaries({ limit: 100 }).then(result => { if (active) setArticles(result.items) }).catch(() => undefined)
    void window.moliu.providers.list().then(items => { if (active) setProviders(items) }).catch(() => undefined)
    void window.moliu.publishing.getWechatChannel().then(value => { if (active) setChannel(value) }).catch(() => undefined)
    return () => { active = false }
  }, [focusArticleId, showToast])

  useEffect(() => {
    if (focusArticleId) setArticleId(focusArticleId)
  }, [focusArticleId])

  useEffect(() => {
    if (!hidden && platform === 'wechat-newspic') {
      void window.moliu.publishing.getWechatChannel().then(setChannel).catch(() => undefined)
    }
  }, [platform, hidden])

  function accept(saved: CardGroup): void {
    setGroup(saved)
    setGroups(items => [saved, ...items.filter(item => item.id !== saved.id)])
    setDirty(false)
  }

  function edit(update: (current: CardGroup) => CardGroup): void {
    setGroup(update)
    setDirty(true)
  }

  async function run(action: () => Promise<void>): Promise<void> {
    setBusy(true)
    try { await action() }
    catch (error) { showToast({ type: 'error', message: errorMessage(error) }) }
    finally { setBusy(false) }
  }

  async function replace(next: () => CardGroup | Promise<CardGroup | null>): Promise<void> {
    if (dirty && !await confirm({ title: '切换卡片组', message: '当前卡片组有未保存的修改。是否放弃修改并切换？', confirmLabel: '放弃并切换' })) return
    await run(async () => {
      const value = await next()
      if (!value) return
      setGroup(value)
      setDirty(!value.updatedAt && (value.pages.length > 0 || Boolean(value.title)))
    })
  }

  async function generate(fillOnly: boolean): Promise<void> {
    const article = fillOnly ? sourceArticle : articles.find(item => item.id === articleId)
    const model = selectedModel
    if (!article || !model) {
      showToast({ type: 'warning', message: '请选择已保存的文章并配置可用文本模型' })
      return
    }
    if (fillOnly && sourceStale) {
      showToast({ type: 'warning', message: '来源文章已更新，请先确认使用新版生成的内容' })
      return
    }
    const make = () => api.generate({
      articleId: article.id, versionId: article.currentVersionId, providerId: model.provider.id, model: model.model.modelId, angle, customAngle
    })
    if (!fillOnly) {
      await replace(make)
      return
    }
    await run(async () => {
      const generated = (await make()).forms[platform]
      edit(current => {
        const form = current.forms[platform]
        return { ...current, forms: { ...current.forms, [platform]: {
          ...form, title: form.title || generated.title, body: form.body || generated.body,
          topics: form.topics || generated.topics, digest: form.digest || generated.digest
        } } }
      })
    })
  }

  async function persist(): Promise<CardGroup> {
    if (!dirty && group.updatedAt) return group
    const saved = await api.save(group)
    accept(saved)
    return saved
  }

  async function deliver(action: 'export' | 'push'): Promise<void> {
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
        throw error
      }
    })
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
      if (files.some(file => !['image/png', 'image/jpeg'].includes(file.type) || file.size > 10 * 1024 * 1024)) throw new Error('请选择 10MB 以内的 PNG 或 JPEG 图片')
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

  const article = articles.find(item => item.id === articleId)
  const canPush = platform === 'wechat-newspic' && channel?.enabled && channel.hasAppSecret && channel.lastTestStatus === 'success'
  const isXiaohongshu = platform === 'xiaohongshu'
  const previewPages = isXiaohongshu ? orderedCardPages(group, platform) : []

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
      <label className="card-workspace-picker">卡片组 <select value={group.updatedAt ? group.id : ''} disabled={busy} onChange={event => {
        const chosen = groups.find(item => item.id === event.target.value)
        if (chosen) void replace(() => chosen)
      }}><option value="">新卡片组</option>{groups.map(item => <option key={item.id} value={item.id}>{item.title || '未命名卡片组'}</option>)}</select></label>
      <button className="button secondary" disabled={busy} onClick={() => void replace(createCardGroup)}>手动新建</button>
      <div className="inline-action-group">
        <button className="button ghost" disabled={busy || !group.pages.length} onClick={() => void replace(() => ({
          ...group, id: crypto.randomUUID(), updatedAt: '', title: group.title ? `${group.title}（副本）`.slice(0, 120) : '', deliveries: []
        }))}>复制卡片组</button>
        <button className="button ghost" disabled={busy || !group.pages.length} onClick={() => void run(async () => { await api.exportEditable(await persist()) })}>导出可编辑数据</button>
        <button className="button ghost" disabled={busy || !group.updatedAt} onClick={() => void (async () => {
          if (!await confirm({ title: '删除卡片组', message: `确认删除「${group.title || '未命名卡片组'}」及其交付记录？此操作不可撤销。`, confirmLabel: '确认删除', danger: true })) return
          await run(async () => {
            await api.remove(group.id)
            const remaining = groups.filter(item => item.id !== group.id)
            setGroups(remaining)
            setGroup(remaining[0] ?? createCardGroup())
            setDirty(false)
            showToast({ type: 'success', message: '卡片组已删除' })
          })
        })()}>删除卡片组</button>
      </div>
      {dirty && <span role="status">有未保存修改</span>}
      {platform === 'wechat-newspic' && <span>{canPush ? `目标公众号 ${channel.appId}` : '验证公众号连接后即可推送草稿'}</span>}
    </div>
    <section className="card-workspace-disclosure">
      <div className="inline-section-heading">导入素材</div>
      <div className="card-workspace-tools">
      <button className="button secondary" disabled={busy} onClick={() => void replace(() => api.importPackage())}>导入发布包</button>
      <label>导入现成图片 <input type="file" multiple accept="image/png,image/jpeg" disabled={busy} onChange={event => {
        const files = Array.from(event.currentTarget.files ?? [])
        event.currentTarget.value = ''
        if (files.length) addImages(files)
      }} /></label>
      <label>选择卡片组 JSON <input type="file" accept=".json" disabled={busy} onChange={event => {
        const file = event.currentTarget.files?.[0]
        if (file && file.size <= 64_000_000) void replace(async () => api.previewImport(await file.text()))
        else if (file) showToast({ type: 'warning', message: '卡片组文件超过导入上限' })
        event.currentTarget.value = ''
      }} /></label>
      <label>或粘贴 JSON <textarea value={importText} onChange={event => setImportText(event.target.value)} disabled={busy} /></label>
      <button className="button secondary" disabled={busy || !importText.trim()} onClick={() => void replace(() => api.previewImport(importText))}>预览导入</button>
      </div>
    </section>
    <section className="card-workspace-disclosure">
      <div className="inline-section-heading">使用文章生成或选图</div>
      <div className="card-workspace-tools">
      <label>来源文章 <select value={articleId} disabled={busy} onChange={event => setArticleId(event.target.value)}>
        <option value="">任选文章</option>{articles.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
      </select></label>
      <label>切入点 <select value={angle} disabled={busy} onChange={event => setAngle(event.target.value as CardAngle)}>
        <option value="update">更新速读</option><option value="tutorial">工具实操</option><option value="comparison">工具对比</option><option value="custom">自定义</option>
      </select></label>
      {angle === 'custom' && <input aria-label="自定义切入点" value={customAngle} onChange={event => setCustomAngle(event.target.value)} disabled={busy} maxLength={500} />}
      <label>生成模型 <select value={modelTarget} disabled={busy} onChange={event => setModelTarget(event.target.value)}>
        {!models.length && <option value="">暂无可用模型</option>}
        {models.map(({ provider, model }) => {
          const value = encodeModelTarget(provider.id, model.modelId)
          return <option key={value} value={value}>{model.displayName}</option>
        })}
      </select></label>
      <button className="button secondary" disabled={busy || !article || !models.length} onClick={() => void generate(false)}>生成卡片组</button>
      <button className="button secondary" disabled={busy || !article} onClick={() => {
        if (article) void replace(() => api.fromArticleImages(article.id, article.currentVersionId))
      }}>使用文章配图</button>
      </div>
    </section>
    </div>
    <div className="card-workspace-columns">
    <div className="card-workspace-editor-column">
    {isXiaohongshu && <section className="xiaohongshu-gallery" aria-label="小红书图片预览">
      <header className="xiaohongshu-gallery-head">
        <h2>笔记图片 <small>{previewPages.length} 张</small></h2>
        <button type="button" className="button secondary compact" aria-expanded={editingCards}
          onClick={() => setEditingCards(value => !value)}>{editingCards ? '收起卡片编辑' : '编辑卡片'}</button>
      </header>
      {previewPages.length ? <ol className="xiaohongshu-gallery-grid">
        {previewPages.map((page, index) => <li key={page.id}>
          <figure>
            <CardPreview page={page} stepNumber={cardStepNumberAt(previewPages, index)} />
            <figcaption>{index === 0 ? '首图' : `第 ${index + 1} 张`}</figcaption>
          </figure>
        </li>)}
      </ol> : <div className="xiaohongshu-gallery-empty">
        <p>{group.pages.length ? '请在发布设置中选择要交付的图片。' : '导入成品图片，或从文章生成卡片组。'}</p>
      </div>}
    </section>}
    {(!isXiaohongshu || editingCards) && <>
    <div className="card-workspace-tools">
      <label>组名 <input value={group.title} disabled={busy} maxLength={120} onChange={event => edit(current => ({ ...current, title: event.target.value }))} /></label>
      {group.source && <span>{sourceArticle?.title ?? '来源文章'} · {sourceStale ? '正文已更新，当前使用原卡片组' : '已关联文章版本'}</span>}
    </div>
    <CardEditor key={group.id} pages={group.pages} disabled={busy} onChange={updatePages} />
    </>}
    </div>
    <aside className="card-workspace-delivery-column" aria-label="发布设置">
    <CardDeliveryPanel platform={platform} group={group} form={group.forms[platform]} busy={busy}
      onChange={form => edit(current => ({ ...current, forms: { ...current.forms, [platform]: form } }))}
      onExport={() => void deliver('export')} onPush={canPush ? () => void deliver('push') : undefined}
      onCopy={(text, label) => void run(async () => {
        await navigator.clipboard.writeText(text)
        showToast({ type: 'success', message: label })
      })}
      onOpenCreator={() => void window.moliu.app.openExternal(platform === 'xiaohongshu' ? 'https://creator.xiaohongshu.com/' : 'https://mp.weixin.qq.com/')}
      onUpdateDelivery={(deliveryId, status, value) => void run(async () => {
        const saved = await persist()
        accept(await api.resolve({ id: saved.id, deliveryId, status, referenceOrUrl: value }))
      })} />
    <section className="card-workspace-disclosure card-workspace-fields"><div className="inline-section-heading">导入或补齐发布字段</div>
      <div className="card-workspace-tools">
      <label>发布字段 JSON <textarea disabled={busy} value={fieldsText} onChange={event => setFieldsText(event.target.value)} placeholder='{"title":"标题","body":"正文","topics":"话题","digest":"摘要"}' /></label>
      <button className="button secondary" disabled={busy || !fieldsText.trim()} onClick={importFields}>导入发布字段</button>
      <button className="button secondary" disabled={busy || !sourceArticle || !models.length} onClick={() => void generate(true)}>生成缺失字段</button>
      </div>
    </section>
    </aside>
    </div>
    {ConfirmPortal}
  </div>
}

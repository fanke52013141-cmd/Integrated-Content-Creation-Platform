import { PageHeader } from '../components/PageHeader'
import { MaterialDocument } from '../components/MaterialDocument'
import { MaterialDetails, MaterialThumbnail, watermarkLabel } from '../components/MaterialDetails'
import { savableResults } from '../../../shared/material-results'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowUpRight,
  BookOpenText,
  Check,
  ExternalLink,
  FileText,

  Image,
  Link2,
  LoaderCircle,
  Plus,
  Search,
  Trash2,
  Upload,
  X
} from 'lucide-react'
import type {
  Material,
  MaterialSearchImageResult,
  MaterialSearchResult,
  MaterialSearchWebResult,
  SearchServiceSummary,
  Topic
} from '../../../shared/contracts'
import type { RouteId } from '../components/Layout'
import type { ToastState } from '../components/Toast'
import { useConfirm } from '../components/useConfirm'
import { FieldError, useFormErrors } from '../components/useFormErrors'
import { ModalBase } from '../components/ModalBase'
import { PageBackButton } from '../components/PageBackButton'
import { Select } from '../components/Select'
import { VirtualList } from '../components/VirtualList'
import { errorMessage, formatDate, isSafeUrl } from '../lib'

/** 素材的来源站点聚合键：优先来源名，其次来源 URL 域名；都没有则不参与站点筛选 */
function sourceSiteOf(material: Material): string {
  if (material.sourceName?.trim()) return material.sourceName.trim()
  try {
    return material.sourceUrl ? new URL(material.sourceUrl).hostname.replace(/^www\./, '') : ''
  } catch {
    return ''
  }
}

interface MaterialsPageProps {  searchService: SearchServiceSummary
  onNavigate(route: RouteId, params?: Record<string, string>): void
  showToast(toast: ToastState): void
  /** 上一步来源路由：提供时显示「返回上一步」，否则沿用默认返回行为 */
  returnTo?: string
  /** 选题交接直接带过来的标题，用于预填搜索框；缺省时由关联选题推导 */
  seedTitle?: string
  /** 预留：从文章页跳回时聚焦的文章 id */
  focusArticleId?: string
}

export function MaterialsPage({
  searchService,
  onNavigate,
  showToast,
  returnTo,
  seedTitle
}: MaterialsPageProps): React.JSX.Element {
  const { confirm, ConfirmPortal } = useConfirm()
  const [view, setView] = useState<'search' | 'collection'>('search')
  const [materials, setMaterials] = useState<Material[]>([])
  const [topics, setTopics] = useState<Topic[]>([])
  const [query, setQuery] = useState('')
  const queryDirty = useRef(false)
  const seeded = useRef(false)
  const [type, setType] = useState<'web' | 'image'>('web')
  const [count, setCount] = useState(10)
  // 只读取一次；清除放到 useEffect（useState 初始化器必须纯：StrictMode 下会双调用，就地删除会丢值）
  const [relatedTopicId, setRelatedTopicId] = useState(() => localStorage.getItem('moliu:material-related-topic-id') ?? '')
  useEffect(() => { localStorage.removeItem('moliu:material-related-topic-id') }, [])
  const [searching, setSearching] = useState(false)
  const [bulkSaving, setBulkSaving] = useState(false)
  const [searchResult, setSearchResult] = useState<MaterialSearchResult>()
  const [manualOpen, setManualOpen] = useState(false)
  const [details, setDetails] = useState<Material>()
  const [editing, setEditing] = useState<Material>()
  const [savingItem, setSavingItem] = useState(false)
  const [urlOpen, setUrlOpen] = useState(false)
  const [clipUrl, setClipUrl] = useState('')
  const [clipping, setClipping] = useState(false)
  const [collectionQuery, setCollectionQuery] = useState('')
  const [collectionKind, setCollectionKind] = useState<'all' | Material['kind']>('all')
  const [usage, setUsage] = useState<Record<string, Array<{ id: string; title: string }>>>({})
  const [usageReady, setUsageReady] = useState(false)
  const [usageFilter, setUsageFilter] = useState<'all' | 'used' | 'unused'>('all')
  // PRD §2.2 集合筛选扩展：来源站点 / 关联选题 / 加入时间
  const [siteFilter, setSiteFilter] = useState('all')
  const [topicFilter, setTopicFilter] = useState('all')
  const [timeRange, setTimeRange] = useState<'all' | '7d' | '30d'>('all')

  async function refresh(): Promise<void> {
    const [nextMaterials, nextTopics] = await Promise.all([
      window.moliu.materials.list(),
      window.moliu.topics.list()
    ])
    setMaterials(nextMaterials)
    setTopics(nextTopics)
    // 引用关系依赖文章库；接口缺失或失败时静默降级，不影响素材列表
    try {
      setUsage(await window.moliu.materials.usage())
      setUsageReady(true)
    } catch {
      setUsage({})
      setUsageReady(false)
    }
  }

  useEffect(() => {
    void refresh().catch((error) => showToast({ type: 'error', message: errorMessage(error) }))
  }, [])

  function changeType(next: 'web' | 'image'): void {
    if (next === type || searching || bulkSaving || savingItem) return
    setSearchResult(undefined)
    setCount(next === 'web' ? 10 : 5)
    setType(next)
  }

  // 选题→素材交接：用关联选题标题预填搜索框，仅在首次且用户尚未输入时生效
  useEffect(() => {
    if (seeded.current || queryDirty.current) return
    const related = topics.find((topic) => topic.id === relatedTopicId)
    const seed = seedTitle?.trim() || related?.fields['选题主题'] || related?.seedKeyword
    if (!seed) return
    setQuery(seed)
    seeded.current = true
  }, [relatedTopicId, seedTitle, topics])

  const savedKeys = useMemo(() => new Set(materials
    .filter((material) => material.externalId)
    .map((material) => `${material.origin}:${material.externalId}`)), [materials])
  const bulkItems = useMemo(() => savableResults(searchResult, savedKeys), [searchResult, savedKeys])
  const searchBusy = searching || bulkSaving || savingItem
  const filteredMaterials = useMemo(() => {
    const needle = collectionQuery.trim().toLocaleLowerCase('zh-CN')
    // 时间范围档（PRD §2.2：按加入时间筛选）
    const rangeStart = timeRange === '7d' ? Date.now() - 7 * 86_400_000 : timeRange === '30d' ? Date.now() - 30 * 86_400_000 : 0
    return materials.filter((material) => {
      if (collectionKind !== 'all' && material.kind !== collectionKind) return false
      if (usageFilter !== 'all') {
        const used = (usage[material.id]?.length ?? 0) > 0
        if (usageFilter === 'used' && !used) return false
        if (usageFilter === 'unused' && used) return false
      }
      if (siteFilter !== 'all' && sourceSiteOf(material) !== siteFilter) return false
      if (topicFilter !== 'all' && material.relatedTopicId !== topicFilter) return false
      if (rangeStart && new Date(material.createdAt).getTime() < rangeStart) return false
      if (!needle) return true
      return [material.title, material.summary, material.sourceName, material.sourceNote]
        .filter(Boolean).some((value) => value!.toLocaleLowerCase('zh-CN').includes(needle))
    })
  }, [collectionKind, collectionQuery, materials, usage, usageFilter, siteFilter, topicFilter, timeRange])

  // 来源站点聚合（按素材的 sourceName / 来源 URL 域名），供站点筛选下拉
  const siteOptions = useMemo(() => {
    const names = new Map<string, number>()
    for (const material of materials) {
      const site = sourceSiteOf(material)
      if (!site) continue
      names.set(site, (names.get(site) ?? 0) + 1)
    }
    return [...names.entries()].sort((left, right) => right[1] - left[1]).map(([site]) => site)
  }, [materials])

  async function search(): Promise<void> {
    if (searchBusy) return
    if (!query.trim()) return showToast({ type: 'error', message: '请输入搜索词' })
    setSearching(true)
    setSearchResult(undefined)
    try {
      const result = await window.moliu.materials.search({ query: query.trim(), type, count })
      setSearchResult(result)
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    } finally {
      setSearching(false)
    }
  }

  async function addSearchResult(result: MaterialSearchWebResult | MaterialSearchImageResult): Promise<void> {
    if (!searchResult || searchBusy) return
    if ('summary' in result && !result.summary.trim()) {
      showToast({ type: 'error', message: '该网页缺少摘要，请查看原文' })
      return
    }
    setSavingItem(true)
    try {
      const saved = await window.moliu.materials.addSearchResult({
        result,
        query: searchResult.query,
        relatedTopicId: relatedTopicId || undefined
      })
      if (saved.created) {
        await refresh()
        showToast({ type: 'success', message: '已加入可复用素材集合' })
      } else {
        await refresh()
        showToast({ type: 'info', message: '该来源已在素材库中' })
      }
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    } finally {
      setSavingItem(false)
    }
  }

  /** 外部链接统一交给主进程白名单打开，失败要给出提示而不是静默无反应 */
  async function openSource(url: string | undefined): Promise<void> {
    if (!url) return
    try {
      const ok = await window.moliu.app.openExternal(url)
      if (!ok) showToast({ type: 'error', message: '无法打开链接：仅支持 http/https 地址' })
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    }
  }

  async function addAllSearchResults(): Promise<void> {
    if (!searchResult || searchBusy || !bulkItems.length) return
    setBulkSaving(true)
    try {
      let ok = 0
      let failed = 0
      for (const item of bulkItems) {
        try {
          const saved = await window.moliu.materials.addSearchResult({ result: item, query: searchResult.query, relatedTopicId: relatedTopicId || undefined })
          if (saved.created) ok += 1
        } catch { /* 单条失败不中断批量，但要计数告知 */ failed += 1 }
      }
      await refresh()
      if (ok && failed) showToast({ type: 'warning', message: `已入库 ${ok} 条，${failed} 条失败（稍后可逐条重试）` })
      else if (ok) showToast({ type: 'success', message: `已批量入库 ${ok} 条素材` })
      else if (failed) showToast({ type: 'error', message: '批量入库失败，请逐条重试' })
      else showToast({ type: 'info', message: '没有可入库的新结果' })
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    } finally {
      setBulkSaving(false)
    }
  }

  async function remove(material: Material): Promise<void> {
    // PRD §2.2：删除前提示下游引用；删除后下游产物中的该素材引用视为已失效
    const referring = usage[material.id] ?? []
    const usageNote = referring.length
      ? `该素材正被 ${referring.length} 篇文章引用（${referring.slice(0, 3).map((item) => item.title).join('、')}${referring.length > 3 ? ' 等' : ''}）。删除后这些文章中的素材引用将标记为已失效，文章本身不受影响。`
      : '当前没有文章引用它。'
    if (!(await confirm({
      title: `删除素材「${material.title}」？`,
      message: `${usageNote}此操作不可撤销。`,
      danger: true,
      confirmLabel: '删除'
    }))) return
    try {
      await window.moliu.materials.remove(material.id)
      await refresh()
      showToast({ type: 'success', message: '素材已删除' })
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    }
  }

  return (
    <div className="page materials-page">
      <PageHeader
        title="素材库"
        leading={returnTo && <PageBackButton label="返回上一步" onClick={() => onNavigate(returnTo as RouteId, returnTo === 'articles' ? { resumeComposer: '1' } : undefined)} />}
        actions={<>
          <button className="button secondary" onClick={() => setUrlOpen(true)}><Link2 size={16} />抓取网页正文</button>
          <button className="button primary" onClick={() => setManualOpen(true)}><Upload size={16} />导入文字 / 研究报告</button>
        </>}
      />

      <section className="material-tabs workspace-tabs">
        <button className={view === 'search' ? 'active' : ''} onClick={() => setView('search')}>搜索素材</button>
        <button className={view === 'collection' ? 'active' : ''} onClick={() => setView('collection')}>我的素材 <small>{materials.length}</small></button>
      </section>

      {view === 'search' ? (
        <section className="material-search-workspace page-workspace">
          <aside className="material-category-rail" aria-label="素材分类">
            <h2>素材分类</h2>
            {([['all', '全部素材'], ['web', '网页'], ['image', '图片'], ['text', '文字']] as const).map(([kind, label]) => (
              <button key={kind} className={kind === 'all' ? 'active' : ''} onClick={() => { setCollectionKind(kind); setView('collection') }}>
                <span>{label}</span><small>{kind === 'all' ? materials.length : materials.filter(item => item.kind === kind).length}</small>
              </button>
            ))}
          </aside>
          <div className="material-search-main">
          {!searchService.hasApiKey || !searchService.enabled ? (
            <>
            <label className="search-field material-local-query"><Search size={16} /><input type="search" value={query} onChange={event => { queryDirty.current = true; setQuery(event.target.value) }} onKeyDown={event => { if (event.key === 'Enter') { setCollectionQuery(query); setCollectionKind('all'); setView('collection') } }} placeholder="在本地素材中搜索关键词…" aria-label="搜索本地素材" /></label>
            <div className="material-search-disabled">
              <div><strong>全网搜索服务尚未配置</strong></div>
              <button className="button secondary compact" onClick={() => onNavigate('providers')}>去配置密钥</button>
            </div>
            </>
          ) : (
            <>
              <div className="material-search-controls">
                <label className="material-query-input"><Search size={20} /><input type="search" inputMode="search" name="query" autoComplete="off" value={query} maxLength={100} onChange={(event) => { queryDirty.current = true; setQuery(event.target.value) }} onKeyDown={(event) => event.key === 'Enter' && !event.nativeEvent.isComposing && void search()} placeholder={type === 'web' ? '输入一个主题、人物、案例或事实关键词…' : '输入一个图片参考关键词…'} /></label>
                <div className="material-search-type">
                  <button className={type === 'web' ? 'active' : ''} aria-pressed={type === 'web'} disabled={searchBusy} onClick={() => changeType('web')}><FileText size={16} />网页</button>
                  <button className={type === 'image' ? 'active' : ''} aria-pressed={type === 'image'} disabled={searchBusy} onClick={() => changeType('image')}><Image size={16} />图片</button>
                </div>
                <Select
                  value={String(count)}
                  onChange={(value) => setCount(Number(value))}
                  ariaLabel="结果数量"
                  options={(type === 'web' ? [5, 10, 20, 30, 50] : [1, 3, 5]).map((item) => ({ value: String(item), label: `${item} 条` }))}
                />
                <button className="button primary" disabled={searchBusy} onClick={() => void search()}>{searching ? <LoaderCircle size={16} className="spin" /> : <Search size={16} />}{searching ? '搜索中…' : '开始搜索'}</button>
              </div>
              <div className="material-search-context">
                <span><Link2 size={16} />关联选题（可选）</span>
                <Select
                  value={relatedTopicId}
                  onChange={setRelatedTopicId}
                  placeholder="不关联选题"
                  ariaLabel="关联选题（可选）"
                  options={[{ value: '', label: '不关联选题' }, ...topics.map((topic) => ({ value: topic.id, label: topic.fields['选题主题'] || topic.seedKeyword }))]}
                />
              </div>
              {searchResult ? (
                <div className="material-search-results">
                  <header>
                    <div><h3>“{searchResult.query}”</h3></div>
                    <div className="material-results-toolbar">
                      <span className="tabular">{searchResult.results.length} 条 · {searchResult.latencyMs}ms</span>
                      {bulkItems.length > 0 && <button className="button secondary compact" disabled={searchBusy} onClick={() => void addAllSearchResults()}>
                        <Plus size={16} />{bulkSaving ? '入库中…' : `批量入库（${bulkItems.length} 条）`}
                      </button>}
                    </div>
                  </header>
                  {!searchResult.results.length && <div className="material-search-empty" role="status">
                    <h3>没有匹配的{type === 'web' ? '网页' : '图片'}</h3>
                    <p>请修改上方关键词后重新搜索。</p>
                  </div>}
                  {searchResult.type === 'web' ? (
                    <div className="web-material-results">
                      {(searchResult.results as MaterialSearchWebResult[]).map((result) => {
                        const saved = savedKeys.has(`doubao_web:${result.id}`)
                        return <article className="web-material-result" key={result.id}>
                          <div className="material-result-main"><button onClick={() => void openSource(result.sourceUrl)}>{result.title}<ExternalLink size={16} /></button><div className="material-result-meta"><span>{result.sourceName || '未知来源'}</span>{result.publishedAt && <span>{formatDate(result.publishedAt)}</span>}{result.authority && <span>{result.authority}</span>}</div>{result.summary.trim()
                            ? <p>{result.summary}</p>
                            : <>{result.snippet && <p>搜索片段：{result.snippet}</p>}<span className="material-result-note">缺少摘要，请查看原文或更换搜索词。</span></>}</div>
                          <button className={`button compact ${saved ? 'secondary' : 'primary'}`} disabled={saved || searchBusy || !result.summary.trim()} onClick={() => void addSearchResult(result)}>{saved ? <Check size={16} /> : <Plus size={16} />}{saved ? '已入库' : '加入素材'}</button>
                        </article>
                      })}
                    </div>
                  ) : (
                    <div className="image-material-results">
                      {(searchResult.results as MaterialSearchImageResult[]).map((result) => {
                        const saved = savedKeys.has(`doubao_image:${result.id}`)
                        return <article key={result.id} className="image-material-result">
                          <MaterialThumbnail url={result.imageUrl} title={result.title} />
                          <div>
                            <strong>{result.title}</strong>
                            <p className="tabular">{result.sourceName || '未知来源'} · {result.imageWidth ?? '?'} × {result.imageHeight ?? '?'} · {watermarkLabel(result.watermark)}</p>
                            <button className="button ghost compact" onClick={() => void openSource(result.sourceUrl)}>查看来源 <ArrowUpRight size={16} /></button>
                          </div>
                          <footer>
                            <span className="material-result-note">授权需自行确认</span>
                            <button className={`button compact ${saved ? 'secondary' : 'primary'}`} disabled={saved || searchBusy} onClick={() => void addSearchResult(result)}>
                              {saved ? <Check size={16} /> : <Plus size={16} />}{saved ? '已入库' : '保存参考'}
                            </button>
                          </footer>
                        </article>
                      })}
                    </div>
                  )}
                </div>
              ) : !materials.length && <div className="material-search-empty"><Search size={32} /><h3>输入关键词开始搜索</h3></div>}
            </>
          )}
          {!searchResult && materials.length > 0 && <section className="material-recent-import">
            <h3>最近导入</h3>
            <button onClick={() => { setCollectionKind('all'); setView('collection') }}>
              <small>{materials[0].sourceName || materials[0].sourceNote || '个人整理'} · {formatDate(materials[0].createdAt)}</small>
              <strong>{materials[0].title}</strong>
              {materials[0].summary && <span>{materials[0].summary}</span>}
            </button>
          </section>}
          </div>
          <aside className="material-saved-rail">
            <header><div><h3>已保存 <small>{materials.length}</small></h3></div><button className="button ghost compact" onClick={() => setView('collection')}>查看全部</button></header>
            <div>
              {materials.slice(0, 4).map((material) => (
                <article key={material.id}>
                  <span className={`material-kind-mark ${material.kind}`}>{material.kind === 'web' ? <FileText size={16} /> : material.kind === 'image' ? <Image size={16} /> : <BookOpenText size={16} />}</span>
                  <div><strong>{material.title}</strong><small>{material.sourceName || material.sourceNote || '个人整理'}</small></div>
                </article>
              ))}
              {!materials.length && <div className="material-rail-empty">暂无素材</div>}
            </div>
          </aside>
        </section>
      ) : (
        <section className="material-collection-workspace page-workspace">
          <header className="material-collection-toolbar"><label className="search-field"><Search size={16} /><input type="search" inputMode="search" name="collectionQuery" autoComplete="off" value={collectionQuery} onChange={(event) => setCollectionQuery(event.target.value)} placeholder="筛选标题、摘要或来源…" /></label><div>{(['all', 'web', 'image', 'text'] as const).map((kind) => <button key={kind} className={collectionKind === kind ? 'active' : ''} onClick={() => setCollectionKind(kind)}>{kind === 'all' ? '全部' : kind === 'web' ? '网页' : kind === 'image' ? '图片' : '文字'}</button>)}</div>{usageReady && <div>{([['all', '全部引用'], ['used', '已引用'], ['unused', '未引用']] as const).map(([value, label]) => <button key={value} className={usageFilter === value ? 'active' : ''} onClick={() => setUsageFilter(value)}>{label}</button>)}</div>}
            {(siteOptions.length > 1 || topics.length > 0) && <details className="material-filter-more"><summary>更多筛选</summary>
              <div className="material-filter-panel">
                {siteOptions.length > 1 && <Select ariaLabel="来源站点" value={siteFilter} onChange={setSiteFilter} options={[{ value: 'all', label: '全部来源站点' }, ...siteOptions.map((site) => ({ value: site, label: site }))]} />}
                {topics.length > 0 && <Select ariaLabel="关联选题" value={topicFilter} onChange={setTopicFilter} options={[{ value: 'all', label: '全部关联选题' }, ...topics.filter((topic) => materials.some((material) => material.relatedTopicId === topic.id)).map((topic) => ({ value: topic.id, label: topic.fields['选题主题'] || topic.seedKeyword || '未命名选题' }))]} />}
                <Select ariaLabel="加入时间" value={timeRange} onChange={(value) => setTimeRange(value as typeof timeRange)} options={[{ value: 'all', label: '全部时间' }, { value: '7d', label: '近 7 天' }, { value: '30d', label: '近 30 天' }]} />
              </div>
            </details>}
            <button className="button primary compact" onClick={() => setManualOpen(true)}><Plus size={16} />添加文字</button></header>
          {filteredMaterials.length ? <div className="material-collection-list"><VirtualList items={filteredMaterials} estimateSize={() => 100} renderItem={(material) => <MaterialRow key={material.id} material={material} refs={usage[material.id] ?? []} onOpen={(url) => void openSource(url)} onDetails={() => setDetails(material)} onRemove={() => void remove(material)} />} /></div> : <div className="large-empty"><h3>{materials.length ? '没有匹配的素材' : '暂无素材'}</h3></div>}
        </section>
      )}

      {details && <MaterialDetails key={details.id} material={details} onOpen={url => void openSource(url)}
        onClose={() => setDetails(undefined)} onEdit={() => { setDetails(undefined); setEditing(details) }} />}
      {(manualOpen || editing) && <ManualMaterialDialog topics={topics} initial={editing}
        onClose={() => { setManualOpen(false); setEditing(undefined) }}
        onSaved={async () => { setManualOpen(false); setEditing(undefined); await refresh() }} showToast={showToast} />}
      {ConfirmPortal}
      <ModalBase open={urlOpen} onClose={() => { if (!clipping) setUrlOpen(false) }} titleId="url-material-title" scrollBody className="manual-material-dialog material-url-dialog">
        <header>
          <div><h3 id="url-material-title">抓取网页正文入素材库</h3><p className="micro-copy">粘贴外部 Deep Research 公开页或深度参考文章链接，自动提取正文全文并保留出处。</p></div>
          <button className="icon-button" disabled={clipping} aria-label="关闭" onClick={() => setUrlOpen(false)}><X size={18} /></button>
        </header>
        <label className="field">
          <span>网页链接（http / https）</span>
          <input
            type="url"
            name="clipUrl"
            autoComplete="off"
            value={clipUrl}
            disabled={clipping}
            onChange={(event) => setClipUrl(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && clipUrl.trim() && !clipping) {
                event.preventDefault()
                void (async () => {
                  setClipping(true)
                  try {
                    const saved = await window.moliu.materials.addUrl({ url: clipUrl.trim(), relatedTopicId: relatedTopicId || undefined })
                    setClipUrl('')
                    setUrlOpen(false)
                    setView('collection')
                    await refresh()
                    showToast({ type: 'success', message: `已抓取「${saved.title}」入素材库` })
                  } catch (error) {
                    showToast({ type: 'error', message: errorMessage(error) })
                  } finally {
                    setClipping(false)
                  }
                })()
              }
            }}
            placeholder="https://example.com/article"
          />
        </label>
        <div className="modal-actions">
          <button className="button secondary" disabled={clipping} onClick={() => setUrlOpen(false)}>取消</button>
          <button
            className="button primary"
            disabled={clipping || !clipUrl.trim()}
            onClick={() => void (async () => {
              setClipping(true)
              try {
                const saved = await window.moliu.materials.addUrl({ url: clipUrl.trim(), relatedTopicId: relatedTopicId || undefined })
                setClipUrl('')
                setUrlOpen(false)
                setView('collection')
                await refresh()
                showToast({ type: 'success', message: `已抓取「${saved.title}」入素材库` })
              } catch (error) {
                showToast({ type: 'error', message: errorMessage(error) })
              } finally {
                setClipping(false)
              }
            })()}
          >
            {clipping ? <LoaderCircle size={16} className="spin" /> : <Link2 size={16} />}
            {clipping ? '正在抓取正文…' : '抓取并入库'}
          </button>
        </div>
      </ModalBase>
    </div>
  )
}

function MaterialRow({ material, refs, onOpen, onDetails, onRemove }: {
  material: Material
  refs: Array<{ id: string; title: string }>
  onOpen(url: string | undefined): void
  onDetails(): void
  onRemove(): void
}): React.JSX.Element {
  const document = material.origin === 'file_upload' || material.hasDocument
  const origin = material.origin === 'file_upload' ? '文档全文' : material.hasDocument ? '网页抓取'
    : material.origin === 'manual_text' ? '手动文字' : material.kind === 'image' ? '图片参考' : '网页摘要'
  return <article className="material-row">
    {material.kind === 'image'
      ? <button className="material-row-preview" aria-label="预览图片" onClick={onDetails}><MaterialThumbnail url={material.imageUrl} title={material.title} /></button>
      : <span className={`material-kind-mark ${material.kind}`}>{material.kind === 'web' ? <FileText size={16} /> : <BookOpenText size={16} />}</span>}
    <div className="material-row-main">
      <div>
        <button className="material-row-title" title={material.title} onClick={onDetails}>{material.title}</button>
        <span className="material-origin">{origin}</span>
      </div>
      <p>{material.kind === 'image' ? `${material.imageWidth ?? '?'} × ${material.imageHeight ?? '?'} · ${watermarkLabel(material.watermark)} · 授权需自行确认` : material.summary}</p>
      <small className="tabular">{material.sourceName || material.sourceNote || sourceSiteOf(material) || '个人整理'} · {formatDate(material.createdAt)}</small>
      {document && <MaterialDocument key={material.id} materialId={material.id} />}
      {refs.length ? <details className="micro-copy"><summary className="badge neutral">被 {refs.length} 篇文章引用</summary>{refs.map((ref) => <div key={ref.id}>{ref.title}</div>)}</details> : null}
    </div>
    <div className="material-row-actions">
      <button className="button secondary compact" onClick={onDetails}>查看详情</button>
      {material.sourceUrl && <button className="icon-button" title="打开来源" aria-label="打开来源" onClick={() => onOpen(material.sourceUrl)}><ExternalLink size={16} /></button>}
      <button className="icon-button danger" title="删除" aria-label="删除" onClick={onRemove}><Trash2 size={16} /></button>
    </div>
  </article>
}

function ManualMaterialDialog({ topics, initial, onClose, onSaved, showToast }: {
  topics: Topic[]
  initial?: Material
  onClose(): void
  onSaved(): Promise<void>
  showToast(toast: ToastState): void
}): React.JSX.Element {
  const [title, setTitle] = useState(initial?.title ?? '')
  const [summary, setSummary] = useState(initial?.summary ?? '')
  const [sourceUrl, setSourceUrl] = useState(initial?.sourceUrl ?? '')
  const [sourceNote, setSourceNote] = useState(initial?.sourceNote ?? '')
  const [relatedTopicId, setRelatedTopicId] = useState(initial?.relatedTopicId ?? '')
  const [saving, setSaving] = useState(false)
  const { validate, errorOf, clearError, setErrorRef } = useFormErrors<{ title: string; summary: string; sourceUrl: string }>()

  async function save(): Promise<void> {
    if (!validate(
      { title, summary, sourceUrl },
      {
        title: (value) => value.trim() ? null : '请填写标题',
        summary: (value) => value.trim() ? null : '请填写摘要或摘录',
        sourceUrl: (value) => !value || isSafeUrl(value) ? null : '请填写有效的 http(s) URL'
      }
    )) return
    setSaving(true)
    try {
      const input = { title, summary, sourceUrl: sourceUrl.trim() || undefined, sourceNote: sourceNote.trim() || undefined, relatedTopicId: relatedTopicId || undefined }
      if (initial) await window.moliu.materials.updateManual(initial.id, input)
      else await window.moliu.materials.addManual(input)
      await onSaved()
      showToast({ type: 'success', message: initial ? '文字素材已更新' : '文字素材已加入可复用集合' })
    } catch (error) { showToast({ type: 'error', message: errorMessage(error) }) } finally { setSaving(false) }
  }
  return <ModalBase open onClose={() => { if (!saving) onClose() }} titleId="manual-material-title" scrollBody className="manual-material-dialog"><header><div><h2 id="manual-material-title">{initial ? '编辑文字素材' : '添加文字素材'}</h2></div><button className="icon-button" disabled={saving} onClick={onClose} aria-label="关闭"><X size={20} /></button></header><div className="manual-material-fields"><label className={`field ${errorOf('title') ? 'has-error' : ''}`}><span>标题</span><input name="title" autoComplete="off" ref={setErrorRef('title')} value={title} maxLength={500} onChange={(event) => { setTitle(event.target.value); clearError('title') }} placeholder="例如：专家访谈摘录…" /><FieldError message={errorOf('title')} /></label><label className={`field ${errorOf('summary') ? 'has-error' : ''}`}><span>摘要 / 摘录</span><textarea name="summary" autoComplete="off" ref={setErrorRef('summary')} value={summary} maxLength={3_000} onChange={(event) => { setSummary(event.target.value); clearError('summary') }} rows={5} placeholder="粘贴相关笔记、观点、事实或访谈摘录…" /><small>{summary.length}/3000</small><FieldError message={errorOf('summary')} /></label><label className={`field ${errorOf('sourceUrl') ? 'has-error' : ''}`}><span>来源链接（可选）</span><input type="url" inputMode="url" name="sourceUrl" autoComplete="off" spellCheck={false} autoCapitalize="off" autoCorrect="off" ref={setErrorRef('sourceUrl')} value={sourceUrl} onChange={(event) => { setSourceUrl(event.target.value); clearError('sourceUrl') }} placeholder="https://…" /><FieldError message={errorOf('sourceUrl')} /></label><label className="field"><span>来源说明（可选）</span><input name="sourceNote" autoComplete="off" value={sourceNote} maxLength={500} onChange={(event) => setSourceNote(event.target.value)} placeholder="例如：个人访谈整理…" /></label><label className="field"><span>关联选题（可选）</span><Select value={relatedTopicId} onChange={setRelatedTopicId} placeholder="不关联选题" ariaLabel="关联选题（可选）" options={[{ value: '', label: '不关联选题' }, ...topics.map((topic) => ({ value: topic.id, label: topic.fields['选题主题'] || topic.seedKeyword }))]} /></label></div><footer><span /><button className="button secondary" disabled={saving} onClick={onClose}>取消</button><button className="button primary" disabled={saving} onClick={() => void save()}>{saving ? <LoaderCircle size={16} className="spin" /> : <Upload size={16} />}{initial ? '保存修改' : '加入素材库'}</button></footer></ModalBase>
}

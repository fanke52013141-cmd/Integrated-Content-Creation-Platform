import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowUpRight,
  Bookmark,
  BookmarkCheck,
  Check,
  CheckCircle2,
  CircleHelp,
  Code2,
  EyeOff,
  FileUp,
  Flame,
  FolderHeart,
  GripVertical,
  Laptop,
  LoaderCircle,
  MessageCircleMore,
  Music2,
  Newspaper,
  Plus,
  Rss,
  RefreshCw,
  RotateCcw,
  Archive,
  Search,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  Tags,
  Trash2,
  Tv2,
  X
} from 'lucide-react'
import type {
  AccountProfileSummary,
  FilterHotspotsResult,
  HotFavorite,
  HotFavoriteTag,
  HotItem,
  HotLabel,
  HotSource,
  HotSourcePreference,
  HotSourceResult,
  HotspotFit,
  ProviderSummary
} from '../../../shared/contracts'
import { errorMessage, MISSING_MODEL_MESSAGE } from '../lib'
import type { RouteId } from '../components/Layout'
import { ImportDialog } from '../components/ImportDialog'
import { ManualHotDialog, type ManualHotInput } from '../components/ManualHotDialog'
import { SourceBadge } from '../components/SourceBadge'
import type { ToastState } from '../components/Toast'
import { useConfirm } from '../components/useConfirm'
import { useGenerationStream, isCancelError } from '../hooks/useGenerationStream'
import { useModelTarget } from '../lib/models'
import { ModalBase } from '../components/ModalBase'
import { Select } from '../components/Select'
import { VirtualList } from '../components/VirtualList'

const REFRESH_CONCURRENCY = 6

export function HotspotsPage({
  accounts,
  providers,
  currentAccountId,
  onNavigate,
  showToast
}: {
  accounts: AccountProfileSummary[]
  providers: ProviderSummary[]
  currentAccountId?: string
  onNavigate(route: RouteId): void
  showToast(toast: ToastState): void
}): React.JSX.Element {
  const { confirm, ConfirmPortal } = useConfirm()
  const [view, setView] = useState<'wall' | 'favorites' | 'filter'>('wall')
  const [sources, setSources] = useState<HotSource[]>([])
  const [hiddenSourceIds, setHiddenSourceIds] = useState<Set<string>>(new Set())
  const [sourceManagerOpen, setSourceManagerOpen] = useState(false)
  const [sourceManagerOrder, setSourceManagerOrder] = useState<HotSource[]>([])
  const [sourceManagerHidden, setSourceManagerHidden] = useState<Set<string>>(new Set())
  const [draggedSourceId, setDraggedSourceId] = useState<string>()
  // dragstart 之后 React 还没来得及提交 state，drop 就可能已经触发；这时 onDrop 闭包里读到的
  // draggedSourceId 还是 undefined，拖拽排序会被静默丢掉（整机负载高时尤其容易复现）。
  // 所以判断依据同步写进 ref，state 只留着画"正在拖拽"的样式。
  const draggingSourceIdRef = useRef<string | undefined>(undefined)
  const [activeSourceId, setActiveSourceId] = useState<string>()
  const [selectedHotKey, setSelectedHotKey] = useState<string>()
  const [sourceQuery, setSourceQuery] = useState('')
  const [weiboDialogOpen, setWeiboDialogOpen] = useState(false)
  const [weiboConfigured, setWeiboConfigured] = useState(false)
  const [weiboUpdatedAt, setWeiboUpdatedAt] = useState<string>()
  const [savingWeibo, setSavingWeibo] = useState(false)
  const [results, setResults] = useState<Record<string, HotSourceResult>>({})
  const [loadingIds, setLoadingIds] = useState<Set<string>>(new Set())
  const [bootError, setBootError] = useState<string>()
  // PRD-热点模块 §4.1：页面必须标明内置服务版本与「草稿数据源、使用前核实来源」
  const [refreshingAll, setRefreshingAll] = useState(false)
  const [favorites, setFavorites] = useState<HotFavorite[]>([])
  const [manualHotOpen, setManualHotOpen] = useState(false)
  const [hotImportOpen, setHotImportOpen] = useState(false)
  const [favoriteFilter, setFavoriteFilter] = useState<'all' | HotFavoriteTag>('all')
  const [showArchived, setShowArchived] = useState(false)
  // 用户自定义标签（迁移 v4 起）：预置两项可重命名/删除，可新增
  const [labels, setLabels] = useState<HotLabel[]>([])
  const [labelsOpen, setLabelsOpen] = useState(false)
  const [favoriteSourceFilter, setFavoriteSourceFilter] = useState('all')
  const [favoriteSearch, setFavoriteSearch] = useState('')
  const [savingFavoriteKeys, setSavingFavoriteKeys] = useState<Set<string>>(new Set())
  const lockedAccounts = useMemo(
    () => accounts.filter((account) => account.status === 'locked'),
    [accounts]
  )
  const availableModels = useMemo(
    () => providers
      .filter((provider) => provider.enabled && provider.hasApiKey)
      .flatMap((provider) => provider.models
        .filter((model) => model.enabled)
        .map((model) => ({ provider, model }))),
    [providers]
  )
  const initialAccount = lockedAccounts.find((account) => account.id === currentAccountId)
    ?? lockedAccounts[0]
  const stream = useGenerationStream('hotspots')
  const [filterModelTarget, setFilterModelTarget] = useModelTarget(availableModels, undefined, 'hotspot.filter')
  const [filterDialogOpen, setFilterDialogOpen] = useState(false)
  const [filterError, setFilterError] = useState('')
  const [filterScope, setFilterScope] = useState<'wall' | 'favorites'>('wall')
  const [filterAccountId, setFilterAccountId] = useState(initialAccount?.id ?? '')
  const [filterSourceIds, setFilterSourceIds] = useState<Set<string>>(new Set())
  const [filterTopN, setFilterTopN] = useState(20)
  const [filterResult, setFilterResult] = useState<FilterHotspotsResult>()
  const [fitFilter, setFitFilter] = useState<'all' | 'high' | 'high-medium'>('all')
  const [ignoredAssessmentKeys, setIgnoredAssessmentKeys] = useState<Set<string>>(new Set())

  const filtering = stream.active
  const favoriteKeys = useMemo(
    () => new Set(favorites.map((favorite) => hotItemKey(favorite.hotItem))),
    [favorites]
  )
  const visibleSources = useMemo(
    () => sources.filter((source) => !hiddenSourceIds.has(source.id)),
    [hiddenSourceIds, sources]
  )
  const activeSource = visibleSources.find((source) => source.id === activeSourceId) ?? visibleSources[0]
  const activeResult = activeSource ? results[activeSource.id] : undefined
  const selectedHot = activeResult?.status === 'ready'
    ? activeResult.items.find(item => hotItemKey(item) === selectedHotKey) ?? activeResult.items[0]
    : undefined
  useEffect(() => {
    if (!activeSourceId && visibleSources[0]) setActiveSourceId(visibleSources[0].id)
    if (activeSourceId && !visibleSources.some((source) => source.id === activeSourceId)) {
      setActiveSourceId(visibleSources[0]?.id)
    }
  }, [activeSourceId, visibleSources])
  const favoritePlatforms = useMemo(() => {
    const platforms = new Map<string, string>()
    for (const favorite of favorites) {
      platforms.set(favorite.hotItem.source, favorite.hotItem.sourceTitle)
    }
    return [...platforms.entries()]
      .map(([id, name]) => ({ id, name }))
      .sort((left, right) => left.name.localeCompare(right.name, 'zh-CN'))
  }, [favorites])
  const filteredFavorites = useMemo(() => {
    const query = favoriteSearch.trim().toLocaleLowerCase('zh-CN')
    return favorites.filter((favorite) => {
      // 归档默认不进列表（PRD §4.2 status: archived）；「含归档」开关显式放开
      if (!showArchived && favorite.status === 'archived') return false
      if (favoriteFilter !== 'all' && !favorite.tags.includes(favoriteFilter)) return false
      if (favoriteSourceFilter !== 'all' && favorite.hotItem.source !== favoriteSourceFilter) {
        return false
      }
      if (!query) return true
      return [
        favorite.hotItem.title,
        favorite.hotItem.sourceTitle,
        favorite.hotItem.desc
      ].some((value) => value.toLocaleLowerCase('zh-CN').includes(query))
    })
  }, [favoriteFilter, favoriteSearch, favoriteSourceFilter, favorites, showArchived])
  const filterCandidates = useMemo(
    () => [...filterSourceIds].flatMap((sourceId) => {
      if (filterScope === 'favorites') {
        return favorites
          .filter((favorite) => favorite.hotItem.source === sourceId)
          .slice(0, filterTopN)
          .map((favorite) => favorite.hotItem)
      }
      const result = results[sourceId]
      return result?.status === 'ready' ? result.items.slice(0, filterTopN) : []
    }),
    [favorites, filterScope, filterSourceIds, filterTopN, results]
  )
  const filterSourceChoices = useMemo(() => {
    if (filterScope === 'favorites') {
      return favoritePlatforms.map((platform) => ({
        id: platform.id,
        name: platform.name,
        count: favorites.filter((favorite) => favorite.hotItem.source === platform.id).length,
        hidden: hiddenSourceIds.has(platform.id)
      }))
    }
    return sources
      .filter((source) => results[source.id]?.status === 'ready')
      .map((source) => ({
        id: source.id,
        name: source.displayName,
        count: results[source.id]?.items.length ?? 0,
        hidden: hiddenSourceIds.has(source.id)
      }))
  }, [favoritePlatforms, favorites, filterScope, hiddenSourceIds, results, sources])
  const visibleAssessments = useMemo(() => {
    if (!filterResult) return []
    return filterResult.assessments.filter((assessment) => {
      const key = hotItemKey(assessment.hotItem)
      if (ignoredAssessmentKeys.has(key)) return false
      if (fitFilter === 'high') return assessment.fit === 'high'
      if (fitFilter === 'high-medium') return assessment.fit !== 'low'
      return true
    })
  }, [filterResult, fitFilter, ignoredAssessmentKeys])

  function openTopicsFromFavorites(): void {
    localStorage.setItem('moliu:topic-favorite-ids', JSON.stringify(filteredFavorites.map((item) => item.id)))
    // 把收藏标题拼成种子关键词，选题页自动预填，省去手抄
    const seed = filteredFavorites
      .slice(0, 3)
      .map((item) => item.hotItem.title)
      .join('；')
      .slice(0, 200)
    if (seed) localStorage.setItem('moliu:topic-seed-keyword', seed)
    onNavigate('topics')
  }

  const readyCount = useMemo(
    () => Object.values(results).filter((result) => result.status === 'ready').length,
    [results]
  )
  const errorCount = useMemo(
    () => Object.values(results).filter((result) => result.status === 'error').length,
    [results]
  )
  const failedSourceIds = useMemo(
    () => Object.values(results).filter((result) => result.status === 'error').map((result) => result.source.id),
    [results]
  )

  const refreshBatch = useCallback(async (batch: string[]): Promise<void> => {
    setLoadingIds((current) => new Set([...current, ...batch]))
    try {
      const next = await window.moliu.hotspots.refresh(batch)
      setResults((current) => {
        const merged = { ...current }
        for (const result of next) merged[result.source.id] = result
        return merged
      })
    } catch (error) {
      // 单平台刷新失败也要可见：否则结果区静默保持旧数据，用户以为刷过了
      showToast({ type: 'error', message: `刷新失败：${errorMessage(error)}` })
    } finally {
      setLoadingIds((current) => {
        const next = new Set(current)
        for (const id of batch) next.delete(id)
        return next
      })
    }
  }, [])

  const refreshAll = useCallback(async (sourceList: HotSource[]): Promise<void> => {
    if (!sourceList.length) return
    setRefreshingAll(true)
    const ids = sourceList.map((source) => source.id)
    let cursor = 0
    const worker = async (): Promise<void> => {
      while (cursor < ids.length) {
        const id = ids[cursor++]
        await refreshBatch([id])
      }
    }
    try {
      await Promise.all(Array.from({ length: Math.min(REFRESH_CONCURRENCY, ids.length) }, () => worker()))
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    } finally {
      setRefreshingAll(false)
    }
  }, [refreshBatch, showToast])

  const retryFailedSources = useCallback(async (): Promise<void> => {
    if (!failedSourceIds.length) return
    setRefreshingAll(true)
    try {
      await refreshBatch(failedSourceIds)
      const remaining = failedSourceIds.length
      showToast({ type: 'info', message: `已重试 ${remaining} 个失败平台，结果以页面状态为准` })
    } finally {
      setRefreshingAll(false)
    }
  }, [failedSourceIds, refreshBatch, showToast])

  // 「含归档」开关切换时重拉收藏列表（服务端按 includeArchived 过滤）
  useEffect(() => {
    void window.moliu.hotspots.listFavorites(showArchived).then(setFavorites).catch(() => undefined)
  }, [showArchived])

  const refreshLabels = useCallback(async (): Promise<void> => {
    try { setLabels(await window.moliu.hotspots.listLabels()) } catch { /* 标签读取失败时用兜底渲染，不阻塞收藏夹 */ }
  }, [])
  useEffect(() => { void refreshLabels() }, [refreshLabels])

  useEffect(() => {
    let disposed = false
    void (async () => {
      try {
        const [bootstrap, savedFavorites, weiboStatus] = await Promise.all([
          window.moliu.hotspots.bootstrap(),
          window.moliu.hotspots.listFavorites(),
          window.moliu.hotspots.getWeiboStatus()
        ])
        if (disposed) return
        setWeiboConfigured(weiboStatus.configured)
        setWeiboUpdatedAt(weiboStatus.updatedAt)
        const orderedSources = applySourcePreferences(bootstrap.sources, bootstrap.preferences)
        setSources(orderedSources)
        setHiddenSourceIds(new Set(
          bootstrap.preferences
            .filter((preference) => preference.hidden)
            .map((preference) => preference.sourceId)
        ))
        setFavorites(savedFavorites)
        setBootError(undefined)
        const initiallyVisible = orderedSources.filter((source) => !bootstrap.preferences.find((preference) => preference.sourceId === source.id)?.hidden)
        await refreshAll(initiallyVisible)
      } catch (error) {
        if (!disposed) setBootError(errorMessage(error))
      }
    })()
    return () => {
      disposed = true
    }
  }, [refreshAll])

  async function openSource(url: string): Promise<void> {
    if (!url) return
    try {
      const ok = await window.moliu.app.openExternal(url)
      if (!ok) showToast({ type: 'error', message: '无法打开链接：仅支持 http/https 地址' })
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    }
  }

  async function addFavorite(item: HotItem, quiet = false): Promise<boolean> {
    const key = hotItemKey(item)
    if (favoriteKeys.has(key)) {
      if (!quiet) showToast({ type: 'success', message: '该热点已经在收藏夹中' })
      return false
    }
    setSavingFavoriteKeys((current) => new Set([...current, key]))
    try {
      const result = await window.moliu.hotspots.addFavorite({
        hotItem: item,
        accountId: currentAccountId,
        tags: ['待选题']
      })
      setFavorites((current) => {
        if (current.some((favorite) => favorite.id === result.favorite.id)) return current
        return [result.favorite, ...current]
      })
      if (!quiet) {
        showToast({
          type: 'success',
          message: result.created ? '已锁定源数据并加入收藏' : '该热点已经在收藏夹中'
        })
      }
      return result.created
    } catch (error) {
      if (!quiet) showToast({ type: 'error', message: errorMessage(error) })
      return false
    } finally {
      setSavingFavoriteKeys((current) => {
        const next = new Set(current)
        next.delete(key)
        return next
      })
    }
  }

  async function saveManualHot(input: ManualHotInput): Promise<boolean> {
    const now = new Date().toISOString()
    const hotItem: HotItem = {
      id: `manual-${crypto.randomUUID()}`,
      title: input.title,
      desc: input.desc,
      url: input.url,
      source: 'manual',
      sourceTitle: input.source || '手动添加',
      subtitle: '',
      updateTime: now,
      hotValue: input.hotValue || undefined,
      rank: 1,
      rawJson: JSON.stringify(input)
    }
    return addFavorite(hotItem)
  }

  /** 批量收藏进行中：串行收藏 10 条可能要几秒，按钮要有明确反馈而不是像没点上 */
  const [batchSaving, setBatchSaving] = useState(false)
  async function addSourceBatch(items: HotItem[]): Promise<void> {
    if (batchSaving) return
    setBatchSaving(true)
    try {
      let created = 0
      for (const item of items.slice(0, 10)) {
        if (await addFavorite(item, true)) created += 1
      }
      showToast({
        type: 'success',
        message: created ? `已收藏 ${created}\u00A0条热点，源数据均已锁定` : '前 10\u00A0条热点均已收藏'
      })
    } finally {
      setBatchSaving(false)
    }
  }

  async function toggleFavoriteTag(favorite: HotFavorite, tag: HotFavoriteTag): Promise<void> {
    const tags = favorite.tags.includes(tag)
      ? favorite.tags.filter((item) => item !== tag)
      : [...favorite.tags, tag]
    try {
      const updated = await window.moliu.hotspots.updateFavoriteTags({
        id: favorite.id,
        tags
      })
      setFavorites((current) =>
        current.map((item) => item.id === updated.id ? updated : item)
      )
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    }
  }

  async function removeFavorite(favorite: HotFavorite): Promise<void> {
    if (!(await confirm({ title: '取消收藏？', message: '将从此收藏夹中移除该热点。', danger: true, confirmLabel: '移除' }))) return
    try {
      await window.moliu.hotspots.removeFavorite(favorite.id)
      setFavorites((current) => current.filter((item) => item.id !== favorite.id))
      showToast({ type: 'success', message: '已取消收藏' })
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    }
  }

  /** 收藏归档/恢复（PRD §4.2）：归档不删除，默认列表隐藏，可随时恢复 */
  async function setFavoriteArchived(favorite: HotFavorite, archived: boolean): Promise<void> {
    try {
      const updated = await window.moliu.hotspots.setFavoriteStatus(favorite.id, archived ? 'archived' : 'active')
      setFavorites((current) => current.map((item) => item.id === favorite.id ? updated : item))
      showToast({ type: 'success', message: archived ? '已归档，收藏夹默认不再显示；勾选「含归档」可查看' : '已恢复为活跃收藏' })
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    }
  }

  async function persistSourcePreferences(
    orderedSources: HotSource[],
    hiddenIds: Set<string>,
    notify = false
  ): Promise<void> {
    try {
      await window.moliu.hotspots.saveSourcePreferences({
        preferences: orderedSources.map((source, index) => ({
          sourceId: source.id,
          hidden: hiddenIds.has(source.id),
          sortOrder: index
        }))
      })
      if (notify) showToast({ type: 'success', message: '平台显示与顺序已保存' })
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    }
  }

  function openSourceManager(): void {
    setSourceManagerOrder([...sources])
    setSourceManagerHidden(new Set(hiddenSourceIds))
    setSourceManagerOpen(true)
  }

  /** 打开微博官方登录窗口（扫码 / 手机号均可），成功后自动提取并加密保存 Cookie */
  async function startWeiboLogin(): Promise<void> {
    setSavingWeibo(true)
    try {
      const status = await window.moliu.hotspots.weiboLogin()
      setWeiboConfigured(status.configured)
      setWeiboUpdatedAt(status.updatedAt)
      showToast({ type: 'success', message: '微博登录成功，Cookie 已自动保存，正在刷新榜单' })
      await refreshBatch(['weibo'])
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    } finally {
      setSavingWeibo(false)
    }
  }

  async function clearWeiboCookie(): Promise<void> {
    if (!(await confirm({ title: '清除微博登录态？', message: '清除后微博热榜将不可用，需要重新配置。', danger: true, confirmLabel: '清除' }))) return
    try {
      await window.moliu.hotspots.clearWeiboCookie()
      setWeiboConfigured(false)
      setWeiboUpdatedAt(undefined)
      showToast({ type: 'success', message: '已清除微博登录态' })
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    }
  }

  async function saveSourceManager(): Promise<void> {
    setSources(sourceManagerOrder)
    setHiddenSourceIds(new Set(sourceManagerHidden))
    setSourceManagerOpen(false)
    await persistSourcePreferences(sourceManagerOrder, sourceManagerHidden, true)
  }

  function openFilterDialog(scope: 'wall' | 'favorites' = 'wall'): void {
    if (!lockedAccounts.length) {
      showToast({ type: 'error', message: '请先创建并锁定一个账号定位' })
      return
    }
    if (!availableModels.length) {
      showToast({ type: 'error', message: MISSING_MODEL_MESSAGE })
      return
    }
    const readySources = sources.filter((source) => results[source.id]?.status === 'ready')
    if (scope === 'wall' && !readySources.length) {
      showToast({ type: 'error', message: '请等待至少一个平台加载完成' })
      return
    }
    if (scope === 'favorites' && !favorites.length) {
      showToast({ type: 'error', message: '收藏夹为空，无法发起筛选' })
      return
    }
    if (!filterAccountId) setFilterAccountId(initialAccount?.id ?? lockedAccounts[0].id)
    setFilterScope(scope)
    setFilterSourceIds(new Set(
      scope === 'favorites'
        ? favoritePlatforms.map((platform) => platform.id)
        : readySources.slice(0, 3).map((source) => source.id)
    ))
    setFilterError('')
    setFilterDialogOpen(true)
  }

  async function runFilter(): Promise<void> {
    const target = decodeModelTarget(filterModelTarget)
    if (!filterAccountId || !target) {
      showToast({ type: 'error', message: '请选择已锁定账号和生成模型' })
      return
    }
    if (!filterCandidates.length) {
      showToast({ type: 'error', message: '至少选择一个已加载平台' })
      return
    }
    if (filterCandidates.length > 200) {
      showToast({ type: 'error', message: '单次最多筛选 200\u00A0条，请减少平台或前 N 名' })
      return
    }

    setFilterError('')
    try {
      const result = await stream.run(() => window.moliu.hotspots.filter({
        accountId: filterAccountId,
        providerId: target.providerId,
        model: target.modelId,
        items: filterCandidates
      }))
      setFilterResult(result)
      setIgnoredAssessmentKeys(new Set())
      setFitFilter('all')
      setView('filter')
      setFilterDialogOpen(false)
      showToast({
        type: 'success',
        message: `已完成 ${result.assessments.length}\u00A0条热点筛选 · ${result.latencyMs}ms`
      })
    } catch (error) {
      // 对话框内直接显示错误：只靠 toast 的话 8 秒就消失，用户不知道为何失败
      setFilterError(isCancelError(error) ? '已取消筛选' : errorMessage(error))
      showToast(isCancelError(error) ? { type: 'info', message: '已取消筛选' } : { type: 'error', message: errorMessage(error) })
    }
  }

  async function adoptAllHigh(): Promise<void> {
    if (!filterResult) return
    let created = 0
    for (const assessment of filterResult.assessments) {
      if (assessment.fit !== 'high' || ignoredAssessmentKeys.has(hotItemKey(assessment.hotItem))) {
        continue
      }
      if (await addFavorite(assessment.hotItem, true)) created += 1
    }
    showToast({
      type: 'success',
      message: created ? `已采纳并锁定 ${created}\u00A0条高契合热点` : '高契合热点均已采纳'
    })
  }

  function ignoreAssessment(item: HotItem): void {
    setIgnoredAssessmentKeys((current) => new Set([...current, hotItemKey(item)]))
  }

  if (bootError) {
    return (
      <section className="hotspot-boot-error">
        <AlertTriangle size={28} />
        <h2>内置热点服务没有启动</h2>
        <p>{bootError}</p>
        <button className="button primary" onClick={() => window.location.reload()}>
          <RefreshCw size={16} />重新启动
        </button>
      </section>
    )
  }

  return (
    <div className="page hotspots-page">
      {/* 2026-10-06：移除页面顶部的 PipelineSteps。
          侧边栏已承载完整 9 阶段流水线导航（shared/creation-flow 派生），
          顶部再放一条同源导航会让用户在两处找同一目的地，
          且这是全站唯一一处重复的流程条——其余页面均无。
          导航统一由侧边栏承担。 */}
      <section className="hotspot-hero">
        <div>
          <h1>
            {view === 'wall'
              ? '热点洞察'
              : view === 'favorites'
                ? '热点收藏'
                : '智能筛选'}
          </h1>
        </div>
        <div className="hotspot-hero-actions">
          {view === 'wall' && (
            <>
              <button className="button secondary" onClick={() => openFilterDialog('wall')}>
                <Sparkles size={16} />智能筛选
              </button>
              <button className="button secondary" onClick={() => setManualHotOpen(true)}>
                <Plus size={16} />手动添加
              </button>
              <button className="button secondary" onClick={() => setHotImportOpen(true)}>
                <FileUp size={16} />导入
              </button>
              <button className="button secondary" onClick={openSourceManager}>
                <Settings2 size={16} />平台设置
              </button>
              <button
                className={`button secondary ${weiboConfigured ? '' : 'weibo-login-need'}`}
                onClick={() => onNavigate('platforms')}
                title="在平台授权页统一管理微博登录态"
              >
                <MessageCircleMore size={16} />微博授权{weiboConfigured ? ' · 已授权' : ' · 未配置'}
              </button>
              <button
                className="button secondary"
                disabled={refreshingAll || failedSourceIds.length === 0}
                onClick={() => void retryFailedSources()}
                title={failedSourceIds.length ? `重试 ${failedSourceIds.length} 个失败平台` : '当前没有失败平台'}
              >
                <RotateCcw size={16} className={refreshingAll ? 'spin' : ''} />重试失败平台{failedSourceIds.length ? `（${failedSourceIds.length}）` : ''}
              </button>
              <button
                className="button primary"
                disabled={refreshingAll || !sources.length}
                onClick={() => void refreshAll(sources)}
              >
                <RefreshCw size={16} className={refreshingAll ? 'spin' : ''} />
                刷新全部
              </button>
            </>
          )}
        </div>
      </section>

      {view === 'wall' && (
        <div className="hotspot-summary" aria-label="热点概览">
          <div><Flame size={20} /><span>显示平台<strong>{visibleSources.length} / {sources.length || '—'}</strong></span></div>
          <div><CheckCircle2 size={20} /><span>已加载<strong>{readyCount}</strong></span></div>
          <div><BookmarkCheck size={20} /><span>已收藏<strong>{favorites.length}</strong></span></div>
          <div><AlertTriangle size={20} /><span>暂不可用<strong>{errorCount}</strong></span></div>
          {refreshingAll && <span className="micro-copy"><LoaderCircle size={16} className="spin" />后台分批加载中</span>}
        </div>
      )}

      <div className="hotspot-view-tabs" role="tablist" aria-label="热点视图">
        <button role="tab" aria-selected={view === 'wall'} onClick={() => setView('wall')}>实时热榜</button>
        <button role="tab" aria-selected={view === 'favorites'} onClick={() => setView('favorites')}>收藏夹 <span>{favorites.length}</span></button>
        <button role="tab" aria-selected={view === 'filter'} onClick={() => setView('filter')}>筛选结果 {filterResult && <span>{filterResult.assessments.length}</span>}</button>
      </div>

      {view === 'wall' ? (
        <>
          <section className="hotspot-radar-layout">
            <aside className="hotspot-source-rail">
              <header><strong>信号源</strong></header>
              <label className="search-field hotspot-source-search"><Search size={16} /><input name="hotspotSourceQuery" value={sourceQuery} onChange={event => setSourceQuery(event.target.value)} placeholder="查找平台…" aria-label="查找信号源" /></label>
              <div>
                {visibleSources.filter(source => source.displayName.toLocaleLowerCase().includes(sourceQuery.trim().toLocaleLowerCase())).map((source) => {
                  const result = results[source.id]
                  return (
                    <button
                      key={source.id}
                      className={activeSource?.id === source.id ? 'active' : ''}
                      onClick={() => setActiveSourceId(source.id)}
                    >
                      <span className={`source-mark source-${source.id}`}><SourcePlatformIcon source={source} /></span>
                      <strong>{source.displayName}</strong>
                      <small className={result?.status === 'error' ? 'source-status-error' : ''}>
                        {result?.status === 'ready' ? '可用' : result?.status === 'error' ? '受限' : ''}
                      </small>
                    </button>
                  )
                })}
                {sourceQuery.trim() && !visibleSources.some(source => source.displayName.toLocaleLowerCase().includes(sourceQuery.trim().toLocaleLowerCase())) && <p className="micro-copy">没有匹配的平台</p>}
              </div>
            </aside>
            <main className="hotspot-feed">
              <header>
                <div><h3>{activeSource?.displayName || '实时榜单'}</h3></div>
                {activeSource && (
                  <div className="hotspot-feed-actions">
                    {activeResult?.status === 'ready' && (
                      <button
                        className="button ghost compact"
                        title="收藏当前平台前 10 条"
                        disabled={batchSaving}
                        onClick={() => void addSourceBatch(activeResult.items)}
                      >
                        {batchSaving ? <LoaderCircle size={16} className="spin" /> : <Bookmark size={16} />}{batchSaving ? '收藏中…' : '收藏前 10 条'}
                      </button>
                    )}
                    <button className="icon-button" aria-label="刷新当前平台" onClick={() => void refreshBatch([activeSource.id])}>
                      <RefreshCw size={16} className={loadingIds.has(activeSource.id) ? 'spin' : ''} />
                    </button>
                  </div>
                )}
              </header>
              {activeResult?.status === 'ready' ? (
                <ol className="hot-item-list">
                  {activeResult.items.map((item) => {
                    const key = hotItemKey(item)
                    const favorited = favoriteKeys.has(key)
                    return (
                      <li key={item.id} className={selectedHot && hotItemKey(selectedHot) === key ? 'selected' : ''}>
                        <span className={`hot-rank rank-${item.rank}`}>{item.rank}</span>
                        <button className="hot-item-link" aria-pressed={selectedHot ? hotItemKey(selectedHot) === key : false} onClick={() => setSelectedHotKey(key)}>
                          <span>{item.title}</span>
                        </button>
                        {item.surging && <span className="hot-surge" title="排名较此前快照跃升 10 位以上">飙升</span>}
                        <span className="hot-value">{item.hotValue || '—'}</span>
                        <button
                          className={`hot-favorite-button ${favorited ? 'active' : ''}`}
                          disabled={favorited || savingFavoriteKeys.has(key)}
                          aria-label={favorited ? '已收藏' : '收藏'}
                          onClick={() => void addFavorite(item)}
                        >
                          {favorited ? <BookmarkCheck size={16} /> : <Bookmark size={16} />}
                        </button>
                      </li>
                    )
                  })}
                </ol>
              ) : (
                <div className="source-loading">
                  {activeResult?.status === 'error' ? <AlertTriangle size={20} /> : <LoaderCircle size={20} className="spin" />}
                  <strong>{activeResult?.status === 'error' ? '暂不可用' : '正在获取榜单'}</strong>
                  {activeResult?.status === 'error' && <small>{activeResult.error}</small>}
                </div>
              )}
            </main>
            <aside className="hotspot-insight-rail">
              {selectedHot && <section className="hotspot-selected">
                <span className="hotspot-selected-label"><CheckCircle2 size={14} />当前热点</span>
                <h3>{selectedHot.title}</h3>
                <div className="hotspot-selected-metrics">
                  <span>来源<strong>{selectedHot.sourceTitle}</strong></span>
                  <span>排名<strong>{selectedHot.rank}</strong></span>
                  {selectedHot.hotValue && <span>热度<strong>{selectedHot.hotValue}</strong></span>}
                </div>
                {selectedHot.desc && <div className="hotspot-selected-description"><strong>热点摘要</strong><p>{selectedHot.desc}</p></div>}
                <div className="hotspot-selected-actions">
                  <button className="button secondary compact" disabled={!selectedHot.url} onClick={() => void openSource(selectedHot.url)}><ArrowUpRight size={16} />查看原文</button>
                  <button className="button secondary compact" disabled={favoriteKeys.has(hotItemKey(selectedHot)) || savingFavoriteKeys.has(hotItemKey(selectedHot))} onClick={() => void addFavorite(selectedHot)}><Bookmark size={16} />{favoriteKeys.has(hotItemKey(selectedHot)) ? '已收藏' : '收藏'}</button>
                  <button className="button primary compact" onClick={() => {
                    const favorite = favorites.find(item => hotItemKey(item.hotItem) === hotItemKey(selectedHot))
                    localStorage.setItem('moliu:topic-favorite-ids', JSON.stringify(favorite ? [favorite.id] : []))
                    localStorage.setItem('moliu:topic-seed-keyword', selectedHot.title.slice(0, 200))
                    onNavigate('topics')
                  }}><Sparkles size={16} />生成选题</button>
                </div>
              </section>}
              <header><strong>收藏 {favorites.length}</strong></header>
              <div className="hotspot-mini-favorites">
                {favorites.slice(0, 5).map((favorite) => (
                  <article key={favorite.id}>
                    <span>{favorite.hotItem.sourceTitle.slice(0, 1)}</span>
                    <strong>{favorite.hotItem.title}</strong>
                  </article>
                ))}
                {!favorites.length && <div className="hotspot-mini-empty">暂无收藏</div>}
              </div>
              <button className="button secondary" disabled={!favorites.length} onClick={() => openFilterDialog('favorites')}>
                <Sparkles size={16} />智能筛选
              </button>
              <button className="button primary" disabled={!favorites.length} onClick={openTopicsFromFavorites}>
                生成选题
              </button>
              {!favorites.length && <small className="form-hint">先收藏热点，才能生成选题</small>}
            </aside>
          </section>
                  </>
      ) : view === 'favorites' ? (
        <section className="favorite-workspace">
          <div className="favorite-toolbar">
            <div className="favorite-filters">
              <label className="search-field">
                <Search size={16} />
                <input
                  type="search"
                  inputMode="search"
                  name="favoriteSearch"
                  autoComplete="off"
                  value={favoriteSearch}
                  onChange={(event) => setFavoriteSearch(event.target.value)}
                  placeholder="搜索收藏热点…"
                />
              </label>
              <div className="favorite-tag-filters" role="group" aria-label="标签筛选">
                <button
                  className={favoriteFilter === 'all' ? 'active' : ''}
                  onClick={() => setFavoriteFilter('all')}
                >
                  全部
                </button>
                {labels.map((label) => (
                  <button
                    key={label.id}
                    className={favoriteFilter === label.name ? 'active' : ''}
                    onClick={() => setFavoriteFilter(label.name)}
                  >
                    {label.name}
                  </button>
                ))}
                <button className="button ghost compact" onClick={() => setLabelsOpen(true)} title="管理标签（重命名 / 删除 / 新增）"><Settings2 size={14} /></button>
              </div>
              <label className="favorite-platform-filter">
                <span>平台</span>
                <Select
                  value={favoriteSourceFilter}
                  onChange={setFavoriteSourceFilter}
                  ariaLabel="平台"
                  options={[{ value: 'all', label: '全部平台' }, ...favoritePlatforms.map((platform) => ({ value: platform.id, label: platform.name }))]}
                />
              </label>
              <label className="favorite-archived-toggle">
                <input type="checkbox" checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} />
                含归档
              </label>
            </div>
            <div className="favorite-actions">
              <span className="favorite-count">{filteredFavorites.length} 条</span>
              <button
                className="button secondary compact"
                disabled={!favorites.length}
                onClick={() => openFilterDialog('favorites')}
              >
                <Sparkles size={16} />智能筛选收藏
              </button>
              <button
                className="button primary compact"
                disabled={!filteredFavorites.length}
                onClick={openTopicsFromFavorites}
              >
                <Sparkles size={16} />用收藏生成选题
              </button>
            </div>
          </div>

          {filteredFavorites.length ? (
            <div className="favorite-list">
              <VirtualList
                items={filteredFavorites}
                estimateSize={() => 80}
                renderItem={(favorite) => (
                  <article className={`favorite-row ${favorite.status === 'archived' ? 'archived' : ''}`} key={favorite.id}>
                    <span className="favorite-source-mark">
                      {favorite.hotItem.sourceTitle.slice(0, 1).toUpperCase()}
                    </span>
                    <div className="favorite-main">
                      <button
                        className="favorite-title"
                        disabled={!favorite.hotItem.url}
                        onClick={() => void openSource(favorite.hotItem.url)}
                      >
                        {favorite.hotItem.title}
                        {favorite.hotItem.url && <ArrowUpRight size={16} />}
                      </button>
                      <div className="favorite-meta">
                        <span>{favorite.hotItem.sourceTitle} · 第 {favorite.hotItem.rank} 名</span>
                        {favorite.hotItem.hotValue && <span>{favorite.hotItem.hotValue}</span>}
                        <span>收藏于 {formatDateTime(favorite.createdAt)}</span>
                        <SourceBadge source={favorite.importSource} />
                        <span className="locked-snapshot"><BookmarkCheck size={16} />源快照已锁定</span>
                        {favorite.status === 'archived' && <span className="badge neutral">已归档</span>}
                      </div>
                    </div>
                    <div className="favorite-tags">
                      <span><Tags size={16} />标签</span>
                      {labels.map((label) => (
                        <button
                          key={label.id}
                          className={favorite.tags.includes(label.name) ? 'active' : ''}
                          onClick={() => void toggleFavoriteTag(favorite, label.name)}
                        >
                          {label.name}
                        </button>
                      ))}
                    </div>
                    <button
                      className="icon-button favorite-remove"
                      title={favorite.status === 'archived' ? '恢复归档' : '归档（不删除）'}
                      aria-label={favorite.status === 'archived' ? '恢复归档' : '归档收藏'}
                      onClick={() => void setFavoriteArchived(favorite, favorite.status !== 'archived')}
                    >
                      {favorite.status === 'archived' ? <RotateCcw size={16} /> : <Archive size={16} />}
                    </button>
                    <button
                      className="icon-button favorite-remove"
                      title="取消收藏"
                      aria-label="取消收藏"
                      onClick={() => void removeFavorite(favorite)}
                    >
                      <Trash2 size={16} />
                    </button>
                  </article>
                )}
              />
            </div>
          ) : (
            <div className="favorite-empty">
              <FolderHeart size={30} />
              <h3>{favorites.length ? '没有匹配的收藏' : '收藏夹还是空的'}</h3>
              <button className="button primary" onClick={() => setView('wall')}>浏览热榜</button>
            </div>
          )}
        </section>
      ) : (
        <section className="filter-results-workspace">
          {filterResult ? (
            <>
              <div className="filter-results-toolbar">
                <div>
                  <span className="eyebrow">AI SCREENING DRAFT</span>
                  <h3>筛选结果 · 待人工采纳</h3>
                  <p>
                    {filterResult.assessments.length} 条 · {filterResult.model} · {filterResult.latencyMs}ms
                  </p>
                </div>
                <div className="filter-result-actions">
                  <button className="button secondary" onClick={() => openFilterDialog(filterScope)}>
                    <RotateCcw size={16} />重新筛选
                  </button>
                  <button className="button primary" onClick={() => void adoptAllHigh()}>
                    <Check size={16} />采纳全部高契合
                  </button>
                </div>
              </div>
              <div className="fit-filter-bar">
                <span className="fit-filter-label">契合度</span>
                <div className="fit-segment" role="group" aria-label="契合度筛选">
                  {([
                    ['all', '全部'],
                    ['high', '仅高契合'],
                    ['high-medium', '高 + 中']
                  ] as const).map(([value, label]) => (
                    <button
                      key={value}
                      className={fitFilter === value ? 'active' : ''}
                      onClick={() => setFitFilter(value)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <span className="fit-filter-count">{visibleAssessments.length} 条可见</span>
              </div>
              <div className="filter-assessment-list">
                {visibleAssessments.map((assessment) => {
                  const key = hotItemKey(assessment.hotItem)
                  const adopted = favoriteKeys.has(key)
                  return (
                    <article className="filter-assessment-row" key={key}>
                      <span className={`fit-badge ${assessment.fit}`}>
                        {fitLabel(assessment.fit)}
                      </span>
                      <div className="filter-assessment-main">
                        <button
                          className="filter-hot-title"
                          disabled={!assessment.hotItem.url}
                          onClick={() => void openSource(assessment.hotItem.url)}
                        >
                          <span>[{assessment.hotItem.sourceTitle}] {assessment.hotItem.title}</span>
                          {assessment.hotItem.url && <ArrowUpRight size={16} />}
                        </button>
                        <dl>
                          <div><dt>判断理由</dt><dd>{assessment.reason}</dd></div>
                          <div><dt>建议角度</dt><dd>{assessment.angle}</dd></div>
                        </dl>
                      </div>
                      <div className="filter-row-actions">
                        <button
                          className="button ghost compact"
                          onClick={() => ignoreAssessment(assessment.hotItem)}
                        >
                          <EyeOff size={16} />忽略
                        </button>
                        <button
                          className={`button compact ${adopted ? 'secondary' : 'primary'}`}
                          disabled={adopted}
                          onClick={() => void addFavorite(assessment.hotItem)}
                        >
                          {adopted ? <BookmarkCheck size={16} /> : <Check size={16} />}
                          {adopted ? '已采纳' : '采纳'}
                        </button>
                      </div>
                    </article>
                  )
                })}
              </div>
            </>
          ) : (
            <div className="favorite-empty">
              <Sparkles size={30} />
              <h3>还没有筛选结果</h3>
              <button className="button primary" onClick={() => openFilterDialog('wall')}>开始智能筛选</button>
            </div>
          )}
        </section>
      )}

      {weiboDialogOpen && (
        <ModalBase open onClose={() => setWeiboDialogOpen(false)} titleId="weibo-login-title" bare className="source-manager-dialog weibo-login-dialog">
          <header>
            <div>
              <span className="eyebrow">WEIBO SESSION</span>
              <h2 id="weibo-login-title">微博登录</h2>
              <p>
                打开微博官方登录窗口，登录后 Cookie 自动加密保存。
              </p>
            </div>
            <button className="icon-button" aria-label="关闭" onClick={() => setWeiboDialogOpen(false)}>
              <X size={20} />
            </button>
          </header>
          <div className="weibo-login-body">
            {weiboConfigured && weiboUpdatedAt && (
              <div className="weibo-login-status">
                <CheckCircle2 size={16} />
                <span>已登录 · 保存于 {formatDateTime(weiboUpdatedAt)}</span>
              </div>
            )}
            <div className={`weibo-login-waiting ${savingWeibo ? 'active' : ''}`}>
              {savingWeibo ? <LoaderCircle size={20} className="spin" /> : <MessageCircleMore size={20} />}
              <strong>
                {savingWeibo
                  ? '已打开微博登录窗口，等待扫码 / 手机号登录完成…'
                  : '准备打开微博官方登录窗口'}
              </strong>
              <small>
                {savingWeibo
                  ? '登录成功后会自动关闭窗口并保存登录态，关闭窗口即取消。'
                  : '支持二维码扫码、手机号等方式，登录后 Cookie 自动获取并仅在本机加密保存。'}
              </small>
            </div>
          </div>
          <footer>
            {weiboConfigured && (
              <button className="button ghost compact" onClick={() => void clearWeiboCookie()}>
                <Trash2 size={16} />清除登录态
              </button>
            )}
            <span />
            <button className="button secondary" onClick={() => setWeiboDialogOpen(false)}>
              关闭
            </button>
            <button className="button primary" disabled={savingWeibo} onClick={() => void startWeiboLogin()}>
              {savingWeibo ? <LoaderCircle size={16} className="spin" /> : <MessageCircleMore size={16} />}
              {savingWeibo ? '等待登录' : '扫码 / 手机号登录'}
            </button>
          </footer>
        </ModalBase>
      )}

      {sourceManagerOpen && (
        <ModalBase open onClose={() => setSourceManagerOpen(false)} titleId="source-manager-title" bare className="source-manager-dialog">
            <header>
              <div>
                <span className="eyebrow">PLATFORM DISPLAY</span>
                <h2 id="source-manager-title">管理热榜平台</h2>
              </div>
              <button
                className="icon-button"
                aria-label="关闭"
                onClick={() => setSourceManagerOpen(false)}
              >
                <X size={20} />
              </button>
            </header>
            <div className="source-manager-tools">
              <span>
                显示 {sourceManagerOrder.length - sourceManagerHidden.size} / {sourceManagerOrder.length}
              </span>
              <button
                className="button ghost compact"
                onClick={() => setSourceManagerHidden(new Set())}
              >
                全部恢复显示
              </button>
            </div>
            <div className="source-manager-list">
              {sourceManagerOrder.map((source, index) => {
                const visible = !sourceManagerHidden.has(source.id)
                return (
                  <article
                    key={source.id}
                    className={draggedSourceId === source.id ? 'dragging' : ''}
                    draggable
                    onDragStart={(event) => {
                      event.dataTransfer.effectAllowed = 'move'
                        event.dataTransfer.setData('text/plain', source.id)
                      draggingSourceIdRef.current = source.id
                      setDraggedSourceId(source.id)
                    }}
                    onDragEnd={() => {
                      draggingSourceIdRef.current = undefined
                      setDraggedSourceId(undefined)
                    }}
                    onDragOver={(event) => event.preventDefault()}
                    onDrop={(event) => {
                      event.preventDefault()
                      const movingId = draggingSourceIdRef.current || event.dataTransfer.getData('text/plain')
                      if (!movingId || movingId === source.id) return
                      draggingSourceIdRef.current = undefined
                      setSourceManagerOrder((current) => moveSource(current, movingId, source.id))
                      setDraggedSourceId(undefined)
                    }}
                  >
                    <GripVertical size={16} />
                    <span className={`source-mark source-${source.id}`}><SourcePlatformIcon source={source} /></span>
                    <span className="source-manager-name">
                      <strong>{source.displayName}</strong>
                    </span>
                      <span className="source-order-controls">
                        <button type="button" className="button ghost compact" aria-label={`上移${source.displayName}`} disabled={index===0} onClick={()=>setSourceManagerOrder(current=>moveSource(current,source.id,current[index-1].id))}>↑</button>
                        <small className="source-manager-order">{index + 1}</small>
                        <button type="button" className="button ghost compact" aria-label={`下移${source.displayName}`} disabled={index===sourceManagerOrder.length-1} onClick={()=>setSourceManagerOrder(current=>moveSource(current,source.id,current[index+1].id))}>↓</button>
                      </span>
                    <label>
                      <input
                        type="checkbox"
                        name="sourceVisible"
                        aria-label={`显示${source.displayName}`}
                        autoComplete="off"
                        checked={visible}
                        onChange={(event) => {
                          setSourceManagerHidden((current) => {
                            const next = new Set(current)
                            if (event.target.checked) next.delete(source.id)
                            else next.add(source.id)
                            return next
                          })
                        }}
                      />
                      {visible ? '显示' : '隐藏'}
                    </label>
                  </article>
                )
              })}
            </div>
            <footer>
              <button className="button secondary" onClick={() => setSourceManagerOpen(false)}>
                取消
              </button>
              <button className="button primary" onClick={() => void saveSourceManager()}>
                保存设置
              </button>
            </footer>
        </ModalBase>
      )}

      {filterDialogOpen && (
        <ModalBase open onClose={() => { if (!filtering) setFilterDialogOpen(false) }} titleId="hotspot-filter-title" bare scrollBody className="hotspot-filter-dialog">
            <header>
              <div>
                <span className="eyebrow">AI HOTSPOT SCREENING</span>
                <h2 id="hotspot-filter-title">{filterScope === 'favorites' ? '筛选收藏热点' : '配置热点筛选'}</h2>
                <p>
                  {filterScope === 'favorites' ? '范围：当前收藏夹。' : '范围：已加载实时热榜。'}
                  仅使用已锁定账号定位，不叠加关键词过滤。
                </p>
              </div>
              <button
                className="icon-button"
                aria-label="关闭"
                disabled={filtering}
                onClick={() => setFilterDialogOpen(false)}
              >
                <X size={20} />
              </button>
            </header>

            <div className="filter-dialog-grid">
              {filterError && <p className="inline-alert filter-error-inline" role="alert" style={{ gridColumn: '1 / -1', margin: 0 }}><AlertTriangle size={16} />{filterError}</p>}
              <label className="field">
                <span>已锁定账号</span>
                <Select
                  value={filterAccountId}
                  onChange={setFilterAccountId}
                  ariaLabel="已锁定账号"
                  autoFocus
                  options={lockedAccounts.map((account) => ({ value: account.id, label: account.name }))}
                />
              </label>
              <label className="field">
                <span>筛选模型</span>
                <Select
                  value={filterModelTarget}
                  onChange={setFilterModelTarget}
                  ariaLabel="筛选模型"
                  options={availableModels.map(({ provider, model }) => ({ value: encodeModelTarget(provider.id, model.modelId), label: model.displayName, hint: provider.displayName }))}
                />
              </label>
              <label className="field">
                <span>每个平台取前 N 名</span>
                <input
                  type="number"
                  inputMode="numeric"
                  name="filterTopN"
                  autoComplete="off"
                  min="10"
                  max="100"
                  value={filterTopN}
                  onChange={(event) => setFilterTopN(
                    Math.min(100, Math.max(10, Number(event.target.value) || 20))
                  )}
                />
              </label>
              <div className="filter-estimate">
                <SlidersHorizontal size={20} />
                <span>
                  <strong>{filterCandidates.length} 条热点</strong>
                  <small>{filterCandidates.length > 200 ? '超过单次 200\u00A0条上限' : '将一次性发送给所选模型'}</small>
                </span>
              </div>
            </div>

            <div className="filter-source-picker">
              <div>
                <strong>选择平台</strong>
                <span>
                  {filterScope === 'favorites'
                    ? '按收藏来源选择'
                    : '隐藏平台仍可在这里参与筛选'}
                </span>
              </div>
              <div className="filter-source-options">
                {filterSourceChoices.map((source) => (
                    <label key={source.id}>
                      <input
                        type="checkbox"
                        name="filterSourceId"
                        autoComplete="off"
                        checked={filterSourceIds.has(source.id)}
                        onChange={(event) => {
                          setFilterSourceIds((current) => {
                            const next = new Set(current)
                            if (event.target.checked) next.add(source.id)
                            else next.delete(source.id)
                            return next
                          })
                        }}
                      />
                      <span>{source.name}{source.hidden ? ' · 已隐藏' : ''}</span>
                      <small>{Math.min(filterTopN, source.count)} 条</small>
                    </label>
                  ))}
              </div>
            </div>

            <footer>
              <span />
              {filtering ? (
                <button className="button danger" onClick={stream.cancel}>
                  取消筛选
                </button>
              ) : (
                <button className="button secondary" onClick={() => setFilterDialogOpen(false)}>
                  取消
                </button>
              )}
              <button
                className="button primary"
                disabled={filtering || !filterCandidates.length || filterCandidates.length > 200}
                onClick={() => void runFilter()}
              >
                {filtering ? <LoaderCircle size={16} className="spin" /> : <Sparkles size={16} />}
                {filtering ? '正在筛选' : '开始筛选'}
              </button>
            </footer>
        </ModalBase>
      )}
      {ConfirmPortal}
      {labelsOpen && <LabelsManagerDialog labels={labels} onClose={() => setLabelsOpen(false)} onChanged={() => { void refreshLabels(); void window.moliu.hotspots.listFavorites(showArchived).then(setFavorites).catch(() => undefined) }} showToast={showToast} />}
      <ManualHotDialog open={manualHotOpen} onClose={() => setManualHotOpen(false)} onSave={saveManualHot} />
      <ImportDialog
        open={hotImportOpen}
        kind="hot-item"
        targetFields={['标题', '链接', '来源', '热度', '摘要']}
        associations={{ accountId: currentAccountId }}
        onClose={() => setHotImportOpen(false)}
        onImported={() => { void window.moliu.hotspots.listFavorites().then(setFavorites) }}
        showToast={showToast}
      />
    </div>
  )
}

function formatDateTime(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  })
}

function SourcePlatformIcon({ source }: { source: HotSource }): React.JSX.Element {
  const key = `${source.id} ${source.displayName}`.toLowerCase()
  if (key.includes('weibo') || key.includes('微博')) return <MessageCircleMore size={16} />
  if (key.includes('zhihu') || key.includes('知乎')) return <CircleHelp size={16} />
  if (key.includes('baidu') || key.includes('百度')) return <Search size={16} />
  if (key.includes('douyin') || key.includes('抖音')) return <Music2 size={16} />
  if (key.includes('bilibili') || key.includes('哔哩')) return <Tv2 size={16} />
  if (key.includes('news') || key.includes('新闻') || key.includes('头条')) return <Newspaper size={16} />
  if (key.includes('ithome') || key.includes('it之家')) return <Laptop size={16} />
  if (key.includes('github') || key.includes('csdn') || key.includes('51cto') || key.includes('36kr')) {
    return <Code2 size={16} />
  }
  return <Rss size={16} />
}

function hotItemKey(item: HotItem): string {
  return `${item.source}:${item.id}`
}

function fitLabel(fit: HotspotFit): string {
  if (fit === 'high') return '高契合'
  if (fit === 'medium') return '中契合'
  return '低契合'
}

function encodeModelTarget(providerId: string, modelId: string): string {
  return JSON.stringify([providerId, modelId])
}

function decodeModelTarget(value: string): { providerId: string; modelId: string } | null {
  try {
    const [providerId, modelId] = JSON.parse(value) as unknown[]
    if (typeof providerId === 'string' && typeof modelId === 'string') {
      return { providerId, modelId }
    }
  } catch {
    // Invalid selection.
  }
  return null
}

function applySourcePreferences(
  sources: HotSource[],
  preferences: HotSourcePreference[]
): HotSource[] {
  const order = new Map(preferences.map((preference) => [
    preference.sourceId,
    preference.sortOrder
  ]))
  return [...sources].sort((left, right) => {
    const leftOrder = order.get(left.id)
    const rightOrder = order.get(right.id)
    if (leftOrder !== undefined && rightOrder !== undefined) return leftOrder - rightOrder
    if (leftOrder !== undefined) return -1
    if (rightOrder !== undefined) return 1
    return sources.indexOf(left) - sources.indexOf(right)
  })
}

function moveSource(sources: HotSource[], movingId: string, targetId: string): HotSource[] {
  const fromIndex = sources.findIndex((source) => source.id === movingId)
  const targetIndex = sources.findIndex((source) => source.id === targetId)
  if (fromIndex < 0 || targetIndex < 0 || fromIndex === targetIndex) return sources
  const next = [...sources]
  const [moving] = next.splice(fromIndex, 1)
  next.splice(targetIndex, 0, moving)
  return next
}

/** 标签管理弹窗：重命名 / 删除 / 新增（迁移 v4 起标签为用户数据） */
function LabelsManagerDialog({ labels, onClose, onChanged, showToast }: {
  labels: HotLabel[]
  onClose(): void
  onChanged(): void
  showToast(toast: ToastState): void
}): React.JSX.Element {
  const [draft, setDraft] = useState('')
  const [editingId, setEditingId] = useState('')
  const [editingName, setEditingName] = useState('')
  const [busy, setBusy] = useState(false)

  const run = async (operation: () => Promise<void>): Promise<void> => {
    setBusy(true)
    try { await operation(); onChanged() } catch (error) { showToast({ type: 'error', message: errorMessage(error) }) } finally { setBusy(false) }
  }

  return (
    <ModalBase open onClose={onClose} titleId="labels-manager-title" bare className="source-manager-dialog labels-manager-dialog">
      <header>
        <div><h2 id="labels-manager-title">管理标签</h2></div>
        <button className="icon-button" aria-label="关闭" onClick={onClose}><X size={20} /></button>
      </header>
      <p className="micro-copy">删除标签会保留收藏。</p>
      <div className="labels-manager-list">
        {labels.map((label) => (
          <div className="labels-manager-row" key={label.id}>
            {editingId === label.id ? (
              <>
                <input
                  aria-label="标签名称"
                  value={editingName}
                  maxLength={10}
                  autoFocus
                  onChange={(event) => setEditingName(event.target.value)}
                  onKeyDown={(event) => { if (event.key === 'Enter' && editingName.trim()) void run(async () => { await window.moliu.hotspots.saveLabel({ id: label.id, name: editingName.trim() }); setEditingId('') }) }}
                />
                <button className="button secondary compact" disabled={busy || !editingName.trim()} onClick={() => void run(async () => { await window.moliu.hotspots.saveLabel({ id: label.id, name: editingName.trim() }); setEditingId('') })}>保存</button>
                <button className="button ghost compact" onClick={() => setEditingId('')}>取消</button>
              </>
            ) : (
              <>
                <strong>{label.name}</strong>
                <button className="button ghost compact" disabled={busy} onClick={() => { setEditingId(label.id); setEditingName(label.name) }}>重命名</button>
                <button className="button ghost compact danger-text" disabled={busy || labels.length <= 1} title={labels.length <= 1 ? '至少保留一个标签' : undefined} onClick={() => void run(async () => { await window.moliu.hotspots.removeLabel(label.id) })}>删除</button>
              </>
            )}
          </div>
        ))}
      </div>
      <footer className="labels-manager-add">
        <input
          aria-label="新标签名称"
          placeholder="新标签名称（≤10 字）"
          value={draft}
          maxLength={10}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter' && draft.trim()) void run(async () => { await window.moliu.hotspots.saveLabel({ name: draft.trim() }); setDraft('') }) }}
        />
        <button className="button secondary compact" disabled={busy || !draft.trim() || labels.length >= 10} onClick={() => void run(async () => { await window.moliu.hotspots.saveLabel({ name: draft.trim() }); setDraft('') })}>新增</button>
      </footer>
    </ModalBase>
  )
}

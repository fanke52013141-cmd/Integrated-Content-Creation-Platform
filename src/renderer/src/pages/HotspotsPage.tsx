import { NumberInput } from '../components/NumberInput'
import { PageHeader } from '../components/PageHeader'
import { SourcePlatformIcon } from '../components/SourcePlatformIcon'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowUpRight,
  Bookmark,
  BookmarkCheck,
  Check,
  KeyRound,
  EyeOff,
  FileUp,
  GripVertical,
  Layers,
  LoaderCircle,
  MessagesSquare,
  MoreHorizontal,
  Plus,
  RefreshCw,
  RotateCcw,
  Archive,
  Search,
  SquarePlay,
  Settings,
  Funnel,
  Trash2,
  X
} from 'lucide-react'
import type {
  AccountProfileSummary,
  FilterHotspotsResult,
  HotFavorite,
  HotItem,
  HotSource,
  HotSourcePreference,
  HotSourceResult,
  HotspotFilterGap,
  HotspotFit,
  ProviderSummary
} from '../../../shared/contracts'
import { errorMessage, formatFullDate, MISSING_MODEL_MESSAGE } from '../lib'
import type { RouteId } from '../components/Layout'
import { ImportDialog } from '../components/ImportDialog'
import { ManualHotDialog, type ManualHotInput } from '../components/ManualHotDialog'
import type { ToastState } from '../components/Toast'
import { useConfirm } from '../components/useConfirm'
import { useGenerationStream, isCancelError } from '../hooks/useGenerationStream'
import { availableModels as textModels, useModelTarget } from '../lib/models'
import {
  MAX_TOPIC_FAVORITES, readTopicDraft, replacesTopicDraft, topicFromFavorites, writeTopicDraft
} from '../../../shared/topic-composer'
import { HOTSPOT_FILTER_BATCH_SIZE, HOTSPOT_FILTER_MAX_ITEMS, hotspotIdentity as hotItemKey, mergeHotspotFilterRetry } from '../../../shared/hotspot-screening'
import { ModalBase } from '../components/ModalBase'
import { Select } from '../components/Select'

const REFRESH_CONCURRENCY = 6
const NO_IGNORED_ITEMS: ReadonlySet<string> = new Set()
type HotspotScope = 'wall' | 'favorites'
type FilterTarget = { providerId: string; modelId: string }
interface ScreeningRun {
  result: FilterHotspotsResult
  scope: HotspotScope
  target: FilterTarget
  ignored: ReadonlySet<string>
}
interface ScreeningState {
  current?: ScreeningRun
  previous?: ScreeningRun
  showingPrevious: boolean
}
const gapLabel: Record<HotspotFilterGap['issue'], string> = {
  missing: '未返回这条判断',
  invalid: '评分或理由不符合要求',
  duplicate: '该序号返回了多条判断',
  ambiguous: '返回了多组互相无法确认的结果',
  format: '未取得符合格式的结果',
  truncated: '模型输出到达长度上限',
  blocked: '供应商明确标记为拒绝或过滤',
  request: '本组请求未取得可用响应',
  'not-run': '前一组请求中断，本组未提交'
}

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
  const [view, setView] = useState<'wall' | 'filter'>('wall')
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
  const [sourceQuery, setSourceQuery] = useState('')
  const [platformAuthOpen, setPlatformAuthOpen] = useState(false)
  const [weiboConfigured, setWeiboConfigured] = useState(false)
  const [weiboUpdatedAt, setWeiboUpdatedAt] = useState<string>()
  const [savingWeibo, setSavingWeibo] = useState(false)
  const [results, setResults] = useState<Record<string, HotSourceResult>>({})
  const [loadingIds, setLoadingIds] = useState<Set<string>>(new Set())
  const [bootError, setBootError] = useState<string>()
  const [refreshingAll, setRefreshingAll] = useState(false)
  const [favorites, setFavorites] = useState<HotFavorite[]>([])
  const [manualHotOpen, setManualHotOpen] = useState(false)
  const [hotImportOpen, setHotImportOpen] = useState(false)
  const [showArchived, setShowArchived] = useState(false)
  // 用户自定义标签（迁移 v4 起）：预置两项可重命名/删除，可新增
  const [savingFavoriteKeys, setSavingFavoriteKeys] = useState<Set<string>>(new Set())
  const lockedAccounts = useMemo(
    () => accounts.filter((account) => account.status === 'locked'),
    [accounts]
  )
  const availableModels = useMemo(() => textModels(providers), [providers])
  const initialAccount = currentAccountId
    ? lockedAccounts.find((account) => account.id === currentAccountId)
    : lockedAccounts[0]
  const [topicSelection, setTopicSelection] = useState<Set<string>>()
  const [offlineAdditions, setOfflineAdditions] = useState<string[]>([])
  const accountEpoch = useRef(0)
  const stream = useGenerationStream('hotspots')
  const [filterModelTarget, setFilterModelTarget] = useModelTarget(availableModels, undefined, 'hotspot.filter')
  const [filterDialogOpen, setFilterDialogOpen] = useState(false)
  const [filterError, setFilterError] = useState('')
  const [filterScope, setFilterScope] = useState<HotspotScope>('wall')
  const [filterAccountId, setFilterAccountId] = useState(initialAccount?.id ?? '')
  const [filterSourceIds, setFilterSourceIds] = useState<Set<string>>(new Set())
  const [excludedFilterItems, setExcludedFilterItems] = useState<Set<string>>(new Set())
  const [filterTopN, setFilterTopN] = useState(20)
  const [screening, setScreening] = useState<ScreeningState>({ showingPrevious: false })
  const [retryNotice, setRetryNotice] = useState('')
  const [bulkAdopting, setBulkAdopting] = useState(false)
  const [fitFilter, setFitFilter] = useState<'all' | 'high' | 'high-medium'>('all')
  const activeScreening = screening.showingPrevious ? screening.previous : screening.current
  const filterResult = activeScreening?.result
  const ignoredAssessmentKeys = activeScreening?.ignored ?? NO_IGNORED_ITEMS

  useLayoutEffect(() => {
    accountEpoch.current += 1
    setFilterAccountId(initialAccount?.id ?? '')
    setScreening({ showingPrevious: false })
    setRetryNotice('')
    setFilterError('')
    setFilterDialogOpen(false)
    setTopicSelection(undefined)
    setOfflineAdditions([])
    setView('wall')
  }, [currentAccountId, initialAccount?.id])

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
  useEffect(() => {
    if (!activeSourceId && visibleSources[0]) setActiveSourceId(visibleSources[0].id)
    if (activeSourceId && !visibleSources.some((source) => source.id === activeSourceId)) {
      setActiveSourceId(visibleSources[0]?.id)
    }
  }, [activeSourceId, visibleSources])
  const activeFavorites = useMemo(() => favorites.filter(favorite => favorite.status !== 'archived'), [favorites])
  const displayedFavorites = favorites.filter(favorite => (favorite.status === 'archived') === showArchived)
  const filterSourceChoices = useMemo(() => {
    const choices = new Map(visibleSources.map(source => [source.id, {
      id: source.id, name: source.displayName, items: [] as HotItem[]
    }]))
    if (filterScope === 'favorites') {
      for (const { hotItem } of activeFavorites) {
        const choice = choices.get(hotItem.source) ?? { id: hotItem.source, name: hotItem.sourceTitle, items: [] }
        choice.items.push(hotItem)
        choices.set(hotItem.source, choice)
      }
    } else {
      for (const choice of choices.values()) {
        const result = results[choice.id]
        if (result?.status === 'ready') choice.items = result.items
      }
    }
    return [...choices.values()]
  }, [activeFavorites, filterScope, results, visibleSources])
  const selectableFilterItems = filterSourceChoices.flatMap(source => filterSourceIds.has(source.id) ? source.items.slice(0, filterTopN) : [])
  const filterCandidates = selectableFilterItems.filter(item => !excludedFilterItems.has(hotItemKey(item)))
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

  async function transferFavorites(chosen: HotFavorite[]): Promise<void> {
    if (!chosen.length) return onNavigate('topics')
    const epoch = accountEpoch.current
    try {
      const next = topicFromFavorites(chosen)
      const previous = readTopicDraft(localStorage, currentAccountId)
      if (replacesTopicDraft(previous, next) && !(await confirm({
        title: '替换当前选题草稿？',
        message: `「${previous.seedKeyword.slice(0, 48) || '未命名主题'}」及其 ${previous.favoriteIds.length} 条引用将替换为「${next.seedKeyword.slice(0, 48)}」和 ${chosen.length} 条热点。取消可保留原草稿。`,
        confirmLabel: '使用新热点'
      }))) return
      if (epoch !== accountEpoch.current) return
      writeTopicDraft(localStorage, currentAccountId, { ...previous, ...next })
      setTopicSelection(undefined)
      onNavigate('topics')
    } catch (error) {
      showToast({ type: 'error', message: `未能带入热点：${errorMessage(error)}` })
    }
  }

  function openTopicsFromFavorites(): void {
    const candidates = bootError && offlineAdditions.length
      ? activeFavorites.filter((item) => offlineAdditions.includes(item.id))
      : activeFavorites
    // 收藏夹是全局的，其他账号收藏的热点只能明确选中，不能默认加入本次请求。
    const matching = candidates.filter((item) => !item.accountId || item.accountId === currentAccountId)
    if (matching.length !== candidates.length || candidates.length > MAX_TOPIC_FAVORITES) {
      setTopicSelection(new Set(matching.slice(0, MAX_TOPIC_FAVORITES).map((item) => item.id)))
      return
    }
    void transferFavorites(matching)
  }

  const topicSelectionDialog = topicSelection && (
    <ModalBase open onClose={() => setTopicSelection(undefined)} titleId="hot-topic-picker-title" className="hot-topic-picker" scrollBody>
      <header>
        <h2 id="hot-topic-picker-title">选择带入选题的热点</h2>
        <button className="icon-button" aria-label="关闭选择" onClick={() => setTopicSelection(undefined)}><X size={18} /></button>
      </header>
      <div>
        <p className="micro-copy">共 {activeFavorites.length} 条，单次最多 {MAX_TOPIC_FAVORITES} 条。默认只勾选当前账号和通用收藏，前 3 条标题用于预填主题。</p>
        <fieldset className="filter-item-picker">
          {activeFavorites.map((favorite) => (
            <label key={favorite.id}>
              <input type="checkbox" name="topicTransferFavorite" checked={topicSelection.has(favorite.id)}
                disabled={!topicSelection.has(favorite.id) && topicSelection.size >= MAX_TOPIC_FAVORITES}
                onChange={(event) => {
                  const next = new Set(topicSelection)
                  if (event.target.checked) next.add(favorite.id)
                  else next.delete(favorite.id)
                  setTopicSelection(next)
                }}
              />
              <span>{favorite.hotItem.title} · {favorite.accountId ? accounts.find(a => a.id === favorite.accountId)?.name || '其他账号' : '通用收藏'}</span>
            </label>
          ))}
        </fieldset>
      </div>
      <footer>
        <button className="button ghost compact" onClick={() => setTopicSelection(new Set())}>清空勾选</button>
        <button className="button primary" disabled={!topicSelection.size} onClick={() => void transferFavorites(activeFavorites.filter(item => topicSelection.has(item.id)))}>带入 {topicSelection.size} 条热点</button>
      </footer>
    </ModalBase>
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


  useEffect(() => {
    let disposed = false
    void (async () => {
      try {
        // 本地收藏不依赖热榜服务；服务离线也能继续手动添加、导入和交接。
        const savedFavorites = await window.moliu.hotspots.listFavorites(true)
        if (disposed) return
        setFavorites(savedFavorites)
        const [bootstrap, weiboStatus] = await Promise.all([
          window.moliu.hotspots.bootstrap(),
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

  async function addFavorite(item: HotItem, quiet = false, accountId = currentAccountId): Promise<boolean> {
    const key = hotItemKey(item)
    if (favoriteKeys.has(key)) {
      if (!quiet) showToast({ type: 'success', message: '该热点已经在收藏夹中' })
      return false
    }
    setSavingFavoriteKeys((current) => new Set([...current, key]))
    try {
      const result = await window.moliu.hotspots.addFavorite({
        hotItem: item,
        accountId,
        tags: ['待选题']
      })
      if (bootError && result.created) setOfflineAdditions((ids) => [result.favorite.id, ...ids])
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

  async function removeFavorite(favorite: HotFavorite): Promise<void> {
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
      setFavorites((current) => current.map((item) => item.id === favorite.id ? { ...item, ...updated } : item))
      showToast({ type: 'success', message: archived ? '已归档' : '已恢复收藏' })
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

  function openFilterDialog(scope: HotspotScope = 'wall'): void {
    if (filtering) return
    if (!lockedAccounts.length) {
      showToast({ type: 'error', message: '请先创建并锁定一个账号定位' })
      return
    }
    if (!availableModels.length) {
      showToast({ type: 'error', message: MISSING_MODEL_MESSAGE })
      return
    }
    if (!filterAccountId) setFilterAccountId(initialAccount?.id ?? '')
    changeFilterScope(scope)
    setFilterError('')
    setFilterDialogOpen(true)
  }

  function changeFilterScope(scope: HotspotScope): void {
    setFilterScope(scope)
    setExcludedFilterItems(new Set())
    setFilterSourceIds(new Set(scope === 'favorites'
      ? activeFavorites.map(({ hotItem }) => hotItem.source)
      : visibleSources.filter(source => results[source.id]?.status === 'ready').slice(0, 3).map(source => source.id)))
  }

  function showFilterResult(result: FilterHotspotsResult): void {
    const done = result.assessments.length, pending = result.unassessed.length
    showToast({
      type: pending ? 'warning' : 'success',
      message: pending ? `已评估 ${done} 条，${pending} 条未评估，可只补评这些条目或手动收藏。` : `已完成 ${done} 条热点筛选`
    })
  }

  async function runFilter(): Promise<void> {
    if (filtering) return
    const target = decodeModelTarget(filterModelTarget)
    if (!filterAccountId || !target) {
      showToast({ type: 'error', message: '请选择已锁定账号和生成模型' })
      return
    }
    if (!filterCandidates.length || filterCandidates.length > HOTSPOT_FILTER_MAX_ITEMS) return

    setFilterError('')
    setRetryNotice('')
    const epoch = accountEpoch.current
    try {
      const result = await stream.run(() => window.moliu.hotspots.filter({
        accountId: filterAccountId, providerId: target.providerId, model: target.modelId, items: filterCandidates
      }))
      if (epoch !== accountEpoch.current) return
      setScreening(state => ({
        current: { result, scope: filterScope, target, ignored: new Set() },
        previous: state.current?.result.assessments.length ? state.current : state.previous,
        showingPrevious: false
      }))
      setFitFilter('all')
      setView('filter')
      setFilterDialogOpen(false)
      showFilterResult(result)
    } catch (error) {
      if (epoch !== accountEpoch.current) return
      // 保留上次结果；错误同时在当前对话框内显示，避免 toast 消失后无处定位。
      const message = isCancelError(error) ? '已取消筛选' : errorMessage(error)
      setFilterError(message)
      showToast({ type: isCancelError(error) ? 'info' : 'error', message })
    }
  }

  const retryModelReady = Boolean(activeScreening && availableModels.some(({ provider, model }) =>
    provider.id === activeScreening.target.providerId && model.modelId === activeScreening.target.modelId))
  async function retryUnassessed(): Promise<void> {
    const previous = screening.current
    if (!previous?.result.unassessed.length || !retryModelReady || screening.showingPrevious || filtering) return
    const items = previous.result.unassessed.map(item => item.hotItem)
    const epoch = accountEpoch.current
    if (!await confirm({
      title: `补评 ${items.length} 条未评估热点？`,
      message: `沿用原账号定位和模型，计划发起 ${Math.ceil(items.length / HOTSPOT_FILTER_BATCH_SIZE)} 组请求，可能产生费用。已评估结果与已收藏热点不会改动。`,
      confirmLabel: '开始补评'
    }) || epoch !== accountEpoch.current) return
    setRetryNotice('')
    try {
      const result = await stream.run(() => window.moliu.hotspots.filter({
        accountId: previous.result.accountId,
        expectedAccountVersionId: previous.result.accountVersionId,
        providerId: previous.target.providerId,
        model: previous.target.modelId,
        items
      }))
      if (epoch !== accountEpoch.current) return
      const merged = mergeHotspotFilterRetry(previous.result, result)
      setScreening(state => state.current === previous ? { ...state, current: { ...previous, result: merged } } : state)
      showFilterResult(merged)
    } catch (error) {
      if (epoch !== accountEpoch.current) return
      const message = isCancelError(error) ? '已取消补评，原有结果仍然保留。' : errorMessage(error)
      setRetryNotice(message)
      showToast({ type: isCancelError(error) ? 'info' : 'error', message })
    }
  }

  const highToAdopt = filterResult?.assessments.filter(assessment => assessment.fit === 'high'
    && !ignoredAssessmentKeys.has(hotItemKey(assessment.hotItem))
    && !favoriteKeys.has(hotItemKey(assessment.hotItem))) ?? []
  async function adoptAllHigh(): Promise<void> {
    if (!filterResult || !highToAdopt.length || bulkAdopting) return
    setBulkAdopting(true)
    try {
      let created = 0
      for (const assessment of highToAdopt) {
        if (await addFavorite(assessment.hotItem, true, filterResult.accountId)) created += 1
      }
      showToast({
        type: created === highToAdopt.length ? 'success' : 'warning',
        message: `已新增 ${created} 条收藏${created < highToAdopt.length ? '，其余请在收藏夹核对或逐条重试' : ''}`
      })
    } finally {
      setBulkAdopting(false)
    }
  }

  function ignoreAssessment(item: HotItem): void {
    setScreening(state => {
      const key = state.showingPrevious ? 'previous' : 'current'
      const active = state[key]
      return active ? { ...state, [key]: { ...active, ignored: new Set([...active.ignored, hotItemKey(item)]) } } : state
    })
  }

  const manualEntryDialogs = <>
    <ManualHotDialog open={manualHotOpen} onClose={() => setManualHotOpen(false)} onSave={saveManualHot} />
    <ImportDialog
      open={hotImportOpen}
      kind="hot-item"
      targetFields={['标题', '链接', '来源', '热度', '摘要']}
      associations={{ accountId: currentAccountId }}
      onClose={() => setHotImportOpen(false)}
      onImported={() => { void window.moliu.hotspots.listFavorites(true).then((items) => {
        if (bootError) setOfflineAdditions((ids) => [...items.filter(item => !favorites.some(old => old.id === item.id)).map(item => item.id), ...ids])
        setFavorites(items)
      }).catch((error) => showToast({ type: 'error', message: errorMessage(error) })) }}
      showToast={showToast}
    />
  </>

  if (bootError) {
    return (
      <section className="hotspot-boot-error">
        <AlertTriangle size={28} />
        <h2>内置热点服务没有启动</h2>
        <p>{bootError}</p>
        <button className="button primary" onClick={() => window.location.reload()}>
          <RefreshCw size={16} />重新启动
        </button>
        <button className="button secondary" onClick={() => setManualHotOpen(true)}>手动添加</button>
        <button className="button secondary" onClick={() => setHotImportOpen(true)}>导入热点</button>
        <p className="micro-copy">本地收藏可用，本次可带入 {offlineAdditions.length || activeFavorites.length} 条热点，单次最多 {MAX_TOPIC_FAVORITES} 条。</p>
        <button className="button secondary" onClick={openTopicsFromFavorites}>去选题</button>
        {manualEntryDialogs}
        {topicSelectionDialog}
        {ConfirmPortal}
      </section>
    )
  }

  return (
    <div className="page hotspots-page">
      <PageHeader
        title="热点洞察"
        tabs={
          <div className="hotspot-view-tabs workspace-tabs" role="tablist" aria-label="热点视图">
            <button role="tab" aria-selected={view === 'wall'} onClick={() => setView('wall')}>实时热榜</button>
            <button role="tab" aria-selected={view === 'filter'} onClick={() => setView('filter')}>筛选结果 {filterResult && <span>{filterResult.assessments.length}</span>}</button>
          </div>
        }
        secondaryActions={view === 'wall' && (
          <div className="hotspot-hero-actions">
            <button className="button secondary" onClick={() => openFilterDialog('wall')}>
              <Funnel aria-hidden="true" size={16} />智能筛选
            </button>
            <button className="button secondary" onClick={() => setManualHotOpen(true)}>
              <Plus size={16} />手动添加
            </button>
            <details className="hotspot-page-actions" onBlur={(event) => { const next = event.relatedTarget as HTMLElement | null; if (next && !event.currentTarget.contains(next)) event.currentTarget.open = false }} onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); event.currentTarget.open = false; event.currentTarget.querySelector('summary')?.focus() } }}>
              <summary className="button secondary" aria-label="更多热点操作"><MoreHorizontal size={16} /></summary>
              <div>
                <button className="button ghost compact" onClick={() => setHotImportOpen(true)}><FileUp size={16} />导入</button>
                <button className="button ghost compact" onClick={openSourceManager}><Settings size={16} aria-hidden="true" />平台设置</button>
                <button className="button ghost compact" onClick={() => setPlatformAuthOpen(true)}><KeyRound size={16} />平台授权</button>
              </div>
            </details>
            <button
              className="button primary"
              disabled={refreshingAll || !sources.length}
              onClick={() => void refreshAll(sources)}
            >
              <RefreshCw size={16} className={refreshingAll ? 'spin' : ''} />
              刷新全部
            </button>
          </div>
        )}
      />

      {view === 'wall' ? (
        <>
          <section className="hotspot-radar-layout">
            <aside className="hotspot-source-rail">
              <div className="hotspot-source-width" aria-hidden="true">
                {visibleSources.map(source => <strong key={source.id}>{source.displayName}</strong>)}
              </div>
              <header><strong>信号源</strong></header>
              <label className="search-field hotspot-source-search"><Search size={16} aria-hidden="true" /><input name="hotspotSourceQuery" value={sourceQuery} onChange={event => setSourceQuery(event.target.value)} aria-label="查找信号源" placeholder="筛选来源…" /></label>
              <div>
                {visibleSources.filter(source => source.displayName.toLocaleLowerCase().includes(sourceQuery.trim().toLocaleLowerCase())).map((source) => {
                  const result = results[source.id]
                  return (
                    <button
                      key={source.id}
                      className={activeSource?.id === source.id ? 'active' : ''}
                      onClick={() => setActiveSourceId(source.id)}
                    >
                      <span className="source-mark" data-unavailable={result?.status === 'error'} title={result?.status === 'error' ? '暂不可用' : undefined}><SourcePlatformIcon source={source} /></span>
                      <strong>{source.displayName}</strong>
                    </button>
                  )
                })}
                {sourceQuery.trim() && !visibleSources.some(source => source.displayName.toLocaleLowerCase().includes(sourceQuery.trim().toLocaleLowerCase())) && <p className="micro-copy">没有匹配的平台</p>}
              </div>
            </aside>
            <section className="hotspot-feed" aria-label="实时榜单">
              <header>
                <div><h3>{activeSource?.displayName || '实时榜单'}</h3></div>
                {activeSource && (
                  <div className="hotspot-feed-actions">
                    {activeResult?.status === 'ready' && activeResult.updateTime && Number.isFinite(Date.parse(activeResult.updateTime)) && (
                      <time dateTime={activeResult.updateTime}>{formatFullDate(activeResult.updateTime)}</time>
                    )}
                    <button className="icon-button" aria-label="刷新当前平台" onClick={() => void refreshBatch([activeSource.id])}>
                      <RefreshCw size={16} className={loadingIds.has(activeSource.id) ? 'spin' : ''} />
                    </button>
                  </div>
                )}
              </header>
              {activeResult?.status === 'ready' ? (
                <ol key={activeSource?.id} className="hot-item-list">
                  {activeResult.items.map((item) => {
                    const key = hotItemKey(item)
                    const favorite = favorites.find(entry => hotItemKey(entry.hotItem) === key)
                    const favorited = Boolean(favorite)
                    return (
                      <li key={key}>
                        <span className={`hot-rank ${item.rank <= 3 ? 'top-rank' : ''}`}>{item.rank}</span>
                        <button className="hot-item-link" title={item.title} disabled={!item.url} onClick={() => void openSource(item.url)}>
                          <span>{item.title}</span>
                          {item.surging && <small className="hot-surge">飙升</small>}
                        </button>
                        <span className="hot-value" title={item.hotValue || undefined}>{item.hotValue || '—'}</span>
                        <button
                          className={`hot-favorite-button ${favorited ? 'active' : ''}`}
                          disabled={savingFavoriteKeys.has(key)}
                          aria-label={favorite ? '取消收藏' : '收藏'}
                          title={favorite ? '取消收藏' : '收藏'}
                          aria-pressed={favorited}
                          onClick={() => void (favorite ? removeFavorite(favorite) : addFavorite(item))}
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
            </section>
            <aside className="hotspot-insight-rail">
              <header><strong>收藏夹</strong>
              <div className="segmented" role="group" aria-label="收藏夹视图">
                <button aria-pressed={!showArchived} className={!showArchived ? 'active' : ''} onClick={() => setShowArchived(false)}>待处理</button>
                <button aria-pressed={showArchived} className={showArchived ? 'active' : ''} onClick={() => setShowArchived(true)}>已归档</button>
              </div>
              </header>
              <div className="hotspot-mini-favorites">
                {displayedFavorites.map(favorite => {
                  const item = favorite.hotItem
                  return <article key={favorite.id}>
                    <button className="hotspot-saved-title" title={item.title} disabled={!item.url} onClick={() => void openSource(item.url)}>
                      <span className="source-mark" data-unavailable={results[item.source]?.status === 'error'} title={item.sourceTitle}><SourcePlatformIcon source={{ id: item.source, displayName: item.sourceTitle }} /></span>
                      <strong>{item.title}</strong>
                    </button>
                    <div className="hotspot-saved-actions">
                      <button className="icon-button" aria-label={showArchived ? '恢复收藏' : '归档收藏'} title={showArchived ? '恢复收藏' : '归档收藏'} onClick={() => void setFavoriteArchived(favorite, !showArchived)}>
                        {showArchived ? <RotateCcw size={16} /> : <Archive size={16} />}
                      </button>
                      <button className="icon-button danger" aria-label="删除收藏" title="删除收藏" onClick={() => void removeFavorite(favorite)}><Trash2 size={16} /></button>
                    </div>
                  </article>
                })}
                {!displayedFavorites.length && <div className="hotspot-mini-empty">{showArchived ? '暂无归档' : '暂无待处理收藏'}</div>}
              </div>
              {!showArchived && <div className="hotspot-saved-footer">
                {activeFavorites.length >= MAX_TOPIC_FAVORITES && <small className="micro-copy">共 {activeFavorites.length} 条 · 单次最多带入 {MAX_TOPIC_FAVORITES} 条</small>}
                <button className="button secondary" disabled={!activeFavorites.length} onClick={() => openFilterDialog('favorites')}><Funnel aria-hidden="true" size={16} />智能筛选</button>
                <button className="button primary" disabled={!activeFavorites.length} onClick={openTopicsFromFavorites}>生成选题</button>
              </div>}
            </aside>
          </section>
        </>
      ) : (
        <section className="filter-results-workspace page-workspace">
          {filterResult ? (
            <>
              <div className="filter-results-toolbar">
                <div>
                  <span className="eyebrow">AI SCREENING DRAFT</span>
                  <h3>筛选结果 · 待人工采纳</h3>
                  <p>
                    已评估 {filterResult.assessments.length} 条 · 未评估 {filterResult.unassessed.length} 条
                    {' · '}{accounts.find(account => account.id === filterResult.accountId)?.name ?? '原筛选账号'}
                    {' · '}{filterResult.model}
                  </p>
                </div>
                <div className="filter-result-actions">
                  {screening.previous && <button className="button secondary" disabled={filtering || bulkAdopting} onClick={() => {
                    setScreening(state => ({ ...state, showingPrevious: !state.showingPrevious }))
                    setFitFilter('all')
                    setRetryNotice('')
                  }}>{screening.showingPrevious ? '返回本次结果' : '查看上一组可用结果'}</button>}
                  <button className="button secondary" disabled={filtering || bulkAdopting} onClick={() => openFilterDialog(activeScreening?.scope)}>
                    <RotateCcw size={16} />重新筛选
                  </button>
                  <button className="button primary" disabled={filtering || bulkAdopting || !highToAdopt.length} onClick={() => void adoptAllHigh()}>
                    <Check size={16} />采纳全部高契合
                  </button>
                </div>
              </div>
              {retryNotice && <p className="inline-alert" role="alert">{retryNotice}</p>}
              {filterResult.unassessed.length > 0 && (
                <section className="hotspot-unassessed" aria-labelledby="hotspot-unassessed-title">
                  <header>
                    <div>
                      <h4 id="hotspot-unassessed-title">未评估 · {filterResult.unassessed.length} 条</h4>
                      <p>未评估不等于低契合。可核对来源后手动收藏，不必等待 AI。</p>
                    </div>
                    {!screening.showingPrevious && (!filtering
                      ? <button className="button secondary" disabled={!retryModelReady || bulkAdopting} onClick={() => void retryUnassessed()}>
                          <RotateCcw size={16} />只补评未评估热点
                        </button>
                      : <button className="button danger" onClick={stream.cancel}>取消补评</button>)}
                  </header>
                  {filtering && !filterDialogOpen && <p role="status">正在逐组补评，已评估的条目不会再次提交。</p>}
                  {!screening.showingPrevious && !retryModelReady && <p className="micro-copy">原筛选模型不可用；可手动收藏，或重新选择模型。</p>}
                  <ul>
                    {filterResult.unassessed.map(({ hotItem, issue }) => {
                      const key = hotItemKey(hotItem)
                      const adopted = favoriteKeys.has(key)
                      return <li key={key}>
                        <div>
                          <button type="button" className="filter-hot-title" disabled={!hotItem.url} onClick={() => void openSource(hotItem.url)}>
                            <span>[{hotItem.sourceTitle}] {hotItem.title}</span>{hotItem.url && <ArrowUpRight size={16} />}
                          </button>
                          <small>{gapLabel[issue]}</small>
                          {hotItem.desc && <p>{hotItem.desc}</p>}
                        </div>
                        <button type="button" className="button secondary compact" disabled={adopted || savingFavoriteKeys.has(key) || bulkAdopting}
                          onClick={() => void addFavorite(hotItem, false, filterResult.accountId)}>
                          {adopted ? <BookmarkCheck size={16} /> : <Bookmark size={16} />}
                          {adopted ? '已收藏' : '手动收藏'}
                        </button>
                      </li>
                    })}
                  </ul>
                </section>
              )}
              {filterResult.assessments.length > 0 && <div className="fit-filter-bar">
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
              </div>}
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
                          disabled={filtering || bulkAdopting}
                          onClick={() => ignoreAssessment(assessment.hotItem)}
                        >
                          <EyeOff size={16} />忽略
                        </button>
                        <button
                          className={`button compact ${adopted ? 'secondary' : 'primary'}`}
                          disabled={adopted || savingFavoriteKeys.has(key) || bulkAdopting}
                          onClick={() => void addFavorite(assessment.hotItem, false, filterResult.accountId)}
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
              <Funnel aria-hidden="true" size={30} />
              <h3>还没有筛选结果</h3>
              <button className="button primary" onClick={() => openFilterDialog('wall')}><Funnel size={16} aria-hidden="true" />开始智能筛选</button>
            </div>
          )}
        </section>
      )}

      {platformAuthOpen && (
        <ModalBase open onClose={() => setPlatformAuthOpen(false)} titleId="hotspot-platform-auth-title" scrollBody className="hotspot-platform-auth">
          <header>
            <h2 id="hotspot-platform-auth-title">平台授权</h2>
            <button className="icon-button" aria-label="关闭" onClick={() => setPlatformAuthOpen(false)}><X size={20} /></button>
          </header>
          <div className="hotspot-platform-auth-list">
            <section>
              <span className="source-mark" aria-hidden="true"><MessagesSquare size={20} /></span>
              <div>
                <strong>新浪微博</strong>
                <small>{savingWeibo ? '等待登录' : weiboConfigured ? '已授权' : '未授权'}{!savingWeibo && weiboConfigured && weiboUpdatedAt ? ` · ${formatDateTime(weiboUpdatedAt)}` : ''}</small>
              </div>
              <div className="hotspot-platform-auth-actions">
                {weiboConfigured && <button className="button ghost compact" disabled={savingWeibo} onClick={() => void clearWeiboCookie()}>清除授权</button>}
                <button className="button primary compact" disabled={savingWeibo} onClick={() => void startWeiboLogin()}>
                  {weiboConfigured ? '重新授权' : '授权'}
                </button>
              </div>
            </section>
            <section>
              <span className="source-mark" aria-hidden="true"><SquarePlay size={20} /></span>
              <div>
                <strong>快手</strong>
                <small>{loadingIds.has('kuaishou') ? '验证中' : results.kuaishou?.status === 'ready' ? '设备凭证可用' : results.kuaishou?.status === 'error' ? '暂不可用' : '自动获取设备凭证'}</small>
              </div>
              <div className="hotspot-platform-auth-actions">
                <button className="button secondary compact" disabled={loadingIds.has('kuaishou')} onClick={() => void refreshBatch(['kuaishou'])}>验证连接</button>
              </div>
            </section>
          </div>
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
            <div className="source-manager-list">
              {sourceManagerOrder.map((source, index) => {
                const visible = !sourceManagerHidden.has(source.id)
                return (
                  <article
                    key={source.id}
                    className={draggedSourceId === source.id ? 'dragging' : ''}
                    onDragOver={(event) => event.preventDefault()}
                    onDrop={(event) => {
                      event.preventDefault()
                      const movingId = draggingSourceIdRef.current
                      if (!movingId || movingId === source.id) return
                      draggingSourceIdRef.current = undefined
                      setSourceManagerOrder((current) => moveSource(current, movingId, source.id))
                      setDraggedSourceId(undefined)
                    }}
                  >
                    <button
                      type="button"
                      className="icon-button source-drag-handle"
                      aria-label={'调整' + source.displayName + '顺序'}
                      title="拖动调整顺序，也可用方向键"
                      draggable
                      onDragStart={event => {
                        event.dataTransfer.effectAllowed = 'move'
                        event.dataTransfer.setData('text/plain', source.id)
                        draggingSourceIdRef.current = source.id
                        setDraggedSourceId(source.id)
                      }}
                      onDragEnd={() => {
                        draggingSourceIdRef.current = undefined
                        setDraggedSourceId(undefined)
                      }}
                      onKeyDown={event => {
                        const direction = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0
                        if (!direction) return
                        event.preventDefault()
                        const target = sourceManagerOrder[index + direction]
                        if (target) setSourceManagerOrder(current => moveSource(current, source.id, target.id))
                      }}
                    ><GripVertical size={16} aria-hidden="true" /></button>
                    <span className={`source-mark source-${source.id}`}><SourcePlatformIcon source={source} /></span>
                    <span className="source-manager-name">
                      <strong>{source.displayName}</strong>
                    </span>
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
                  </article>
                )
              })}
            </div>
            <footer className="source-manager-footer">
              <div className="source-manager-tools">
                <output className="source-manager-count" aria-label="已显示的平台数 / 平台总数">
                  <Layers size={16} aria-hidden="true" />
                  {sourceManagerOrder.length - sourceManagerHidden.size} / {sourceManagerOrder.length}
                </output>
                <button
                  type="button"
                  className="button secondary compact"
                  disabled={!sourceManagerHidden.size}
                  onClick={() => setSourceManagerHidden(new Set())}
                >
                  <RotateCcw size={14} aria-hidden="true" />
                  全部恢复
                </button>
              </div>
              <button className="button secondary compact" onClick={() => setSourceManagerOpen(false)}>
                取消
              </button>
              <button className="button primary compact" onClick={() => void saveSourceManager()}>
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
                <NumberInput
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
            </div>

            <div className="filter-source-picker">
              <div>
                <strong>选择平台</strong>
                <div className="segmented" role="group" aria-label="筛选范围">
                  <button type="button" aria-pressed={filterScope === 'wall'} className={filterScope === 'wall' ? 'active' : ''} disabled={filtering} onClick={() => changeFilterScope('wall')}>实时热榜</button>
                  <button type="button" aria-pressed={filterScope === 'favorites'} className={filterScope === 'favorites' ? 'active' : ''} disabled={filtering} onClick={() => changeFilterScope('favorites')}>收藏</button>
                </div>
              </div>
              <div className="filter-source-options">
                {filterSourceChoices.map((source) => (
                    <label key={source.id}>
                      <input
                        type="checkbox"
                        name="filterSourceId"
                        autoComplete="off"
                        checked={filterSourceIds.has(source.id)}
                        disabled={filtering}
                        onChange={(event) => {
                          setFilterSourceIds((current) => {
                            const next = new Set(current)
                            if (event.target.checked) next.add(source.id)
                            else next.delete(source.id)
                            return next
                          })
                        }}
                      />
                      <span>{source.name}</span>
                      <small>{Math.min(filterTopN, source.items.length)} 条</small>
                    </label>
                  ))}
              </div>
            </div>

            <fieldset className="filter-item-picker" disabled={filtering}>
              <legend>选择热点</legend>
              <p className="micro-copy">筛选发送所选热点的标题、来源和已有摘要等字段，不读取链接正文。输出缺项时，可只补评未评估的条目，或手动收藏。</p>
              {selectableFilterItems.map(item => {
                const key = hotItemKey(item)
                return <label key={key}>
                  <input type="checkbox" checked={!excludedFilterItems.has(key)} onChange={event => {
                    const checked = event.target.checked
                    setExcludedFilterItems(current => {
                      const next = new Set(current)
                      if (checked) next.delete(key)
                      else next.add(key)
                      return next
                    })
                  }} />
                  <span>{item.title}</span>
                </label>
              })}
              {!selectableFilterItems.length && <p>所选平台暂无热点</p>}
            </fieldset>

            <footer>
              <span className="hotspot-filter-count" role="status">
                {filterCandidates.length > HOTSPOT_FILTER_MAX_ITEMS ? `单次最多筛选 ${HOTSPOT_FILTER_MAX_ITEMS} 条`
                  : filterCandidates.length > 0
                    ? `已选 ${filterCandidates.length} 条，计划 ${Math.ceil(filterCandidates.length / HOTSPOT_FILTER_BATCH_SIZE)} 组请求${filtering ? '，正在筛选…' : ''}`
                    : '请先选择热点'}
              </span>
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
                disabled={filtering || !filterCandidates.length || filterCandidates.length > HOTSPOT_FILTER_MAX_ITEMS}
                onClick={() => void runFilter()}
              >
                {filtering ? <LoaderCircle size={16} className="spin" /> : <Funnel aria-hidden="true" size={16} />}
                {filtering ? '正在筛选' : '开始筛选'}
              </button>
            </footer>
        </ModalBase>
      )}
      {topicSelectionDialog}
      {ConfirmPortal}
      {manualEntryDialogs}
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

import { SourcePlatformIcon } from '../components/SourcePlatformIcon'
import { orderTopicDialogFields } from '../topic-dialog-fields'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  BookmarkCheck,
  ChevronDown,
  ChevronUp,
  FileUp,
  FolderHeart,
  LibraryBig,
  Link2,
  LoaderCircle,
  Lock,
  LockOpen,
  MoreHorizontal,
  Pencil,
  Plus,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Trash2,
  Zap,
  X
} from 'lucide-react'
import type {
  AccountProfileSummary,
  HotFavorite,
  ProviderSummary,
  Topic,
  TopicSchemaField
} from '../../../shared/contracts'
import { createDefaultTopicSchema } from '../../../shared/domain'
import type { RouteId } from '../components/Layout'
import type { ToastState } from '../components/Toast'
import { useConfirm } from '../components/useConfirm'
import { ModalBase } from '../components/ModalBase'
import { Select } from '../components/Select'
import { Segmented } from '../components/Segmented'
import { VirtualList } from '../components/VirtualList'
import { StreamingPreview } from '../components/StreamingPreview'
import { PageHeader } from '../components/PageHeader'
import { ExportMenu } from '../components/ExportMenu'
import { ImportDialog } from '../components/ImportDialog'
import { ManualTopicDialog } from '../components/ManualTopicDialog'
import { SourceBadge } from '../components/SourceBadge'
import { useGenerationStream, isCancelError } from '../hooks/useGenerationStream'
import {
  filterTopicList, ideaAlreadySaved, LEGACY_TOPIC_SEED, MAX_TOPIC_ACCOUNTS, MAX_TOPIC_FAVORITES, MAX_TOPIC_SEEDS,
  readTopicDraft, topicInputError, topicSeedLines, topicTitleField, writeTopicDraft, type TopicDraft
} from '../../../shared/topic-composer'
import { availableModels, decodeModelTarget, encodeModelTarget, useModelTarget } from '../lib/models'
import { errorMessage, formatDate, MISSING_MODEL_MESSAGE, SELECT_MODEL_MESSAGE } from '../lib'

type TopicView = 'drafts' | 'library'

interface TopicsPageProps {
  accounts: AccountProfileSummary[]
  providers: ProviderSummary[]
  onRefresh(): Promise<void>
  currentAccountId?: string
  focusTopicId?: string
  onNavigate(route: RouteId, params?: Record<string, string>): void
  showToast(toast: ToastState): void
}

export function TopicsPage({
  accounts,
  providers,
  onRefresh,
  currentAccountId,
  focusTopicId,
  onNavigate,
  showToast
}: TopicsPageProps): React.JSX.Element {
  const { confirm, ConfirmPortal } = useConfirm()
  const stream = useGenerationStream('topics')
  const [topics, setTopics] = useState<Topic[]>([])
  const [loading, setLoading] = useState(true)
  const [schema, setSchema] = useState<TopicSchemaField[]>([])
  const [favorites, setFavorites] = useState<HotFavorite[]>([])
  const [view, setView] = useState<TopicView>('drafts')
  const lockedAccounts = useMemo(() => accounts.filter((account) => account.status === 'locked'), [accounts])
  const currentLockedId = lockedAccounts.find((account) => account.id === currentAccountId)?.id
  const [draft, setDraft] = useState(() => readTopicDraft(localStorage, currentAccountId))
  const activeDraft = useRef<TopicDraft | undefined>(draft)
  const ideaInFlight = useRef(false)
  const accountIds = useMemo(() => new Set(draft.accountIds ?? (currentLockedId ? [currentLockedId] : [])), [draft.accountIds, currentLockedId])
  const invalidAccounts = [...accountIds].some(id => !lockedAccounts.some(account => account.id === id))
  const alreadySaved = ideaAlreadySaved(draft, accountIds, topics)
  const [legacySeed, setLegacySeed] = useState(() => localStorage.getItem(LEGACY_TOPIC_SEED))
  const [draftError, setDraftError] = useState('')
  const [savingIdea, setSavingIdea] = useState(false)
  const { seedKeyword, count = 3, poolMode = 'round-robin' } = draft
  const favoriteIds = useMemo(() => new Set(draft.favoriteIds), [draft])
  function updateDraft(changes: Partial<TopicDraft>): void {
    const next = { ...draft, accountIds: [...accountIds], ...changes }
    activeDraft.current = next
    setDraft(next)
    try {
      writeTopicDraft(localStorage, currentAccountId, next)
      setDraftError('')
    } catch {
      setDraftError('本地暂存失败，请先保存想法再离开。')
    }
  }
  const [lastFailed, setLastFailed] = useState<Array<{ index: number; message: string; taskId?: string; accountId?: string; seedKeyword?: string }>>([])
  const [listQuery, setListQuery] = useState('')
  const [accountFilter, setAccountFilter] = useState<'all' | 'current'>('all')
  const [schemaOpen, setSchemaOpen] = useState(false)
  const [editing, setEditing] = useState<Topic>()
  const [manualOpen, setManualOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [exporting, setExporting] = useState(false)

  // 切换侧栏账号时原子替换主题、来源和账号池，不让旧账号出现在新账号的首帧或提交中。
  useLayoutEffect(() => {
    const next = readTopicDraft(localStorage, currentAccountId)
    activeDraft.current = next
    setDraft(next)
    setDraftError('')
    setManualOpen(false)
    return () => { activeDraft.current = undefined }
  }, [currentAccountId])

  const models = useMemo(() => availableModels(providers), [providers])
  const [modelTarget, setModelTarget] = useModelTarget(models, undefined, 'topic.generate')

  // 只去重，不截断。超限时保留整份输入，按钮和键盘快捷键共用同一条校验。
  const seedKeywords = useMemo(() => topicSeedLines(seedKeyword), [seedKeyword])
  const inputError = topicInputError(seedKeywords, favoriteIds.size, accountIds.size)
  /** 穷举模式的产物数 = 账号数（通用创作为 1）× 关键词数 × 每组数量；轮询恒为 count */
  const plannedOutputs = poolMode === 'exhaustive'
    ? Math.max(accountIds.size, 1) * seedKeywords.length * count
    : count

  async function refresh(): Promise<void> {
    const [nextTopics, nextSchema, nextFavorites] = await Promise.all([
      window.moliu.topics.list(),
      window.moliu.topics.getSchema(),
      window.moliu.hotspots.listFavorites()
    ])
    setTopics(nextTopics)
    setSchema(nextSchema)
    setFavorites(nextFavorites)
  }

  useEffect(() => {
    void refresh().catch((error) => showToast({ type: 'error', message: errorMessage(error) })).finally(() => setLoading(false))
  }, [])

  // 任务中心「打开结果」：带 topicId 进入时直接展开对应选题的编辑器，并切到它所在的视图
  useEffect(() => {
    if (!focusTopicId) return
    let alive = true
    void window.moliu.topics.list().then((list) => {
      const target = list.find((topic) => topic.id === focusTopicId)
      if (!alive || !target) return
      setView(target.isInLibrary ? 'library' : 'drafts')
      setEditing(target)
    }).catch(() => undefined)
    return () => { alive = false }
  }, [focusTopicId])

  const selectedFavorites = favorites.filter((favorite) => favoriteIds.has(favorite.id))
  const invalidFavorites = !loading && selectedFavorites.length !== favoriteIds.size
  const displayedTopics = filterTopicList(topics, view === 'library', accountFilter === 'current', currentAccountId, listQuery)
  const selectedAccounts = lockedAccounts.filter(account => accountIds.has(account.id))

  async function exportTopics(format: 'json' | 'markdown', all = false): Promise<void> {
    const rows = all ? topics : displayedTopics
    if (!rows.length) return showToast({ type: 'info', message: '还没有可导出的选题' })
    if (all) {
      const accountNames = [...new Set(rows.flatMap((topic) => topic.accountIds.length
        ? topic.accountIds.map((id) => accounts.find((account) => account.id === id)?.name || '已删除账号')
        : ['通用创作']))]
      if (!(await confirm({
        title: `导出全部 ${rows.length} 条选题？`,
        message: `将忽略当前筛选，包含草稿及选题库。范围：${accountNames.join('、')}。`,
        confirmLabel: '导出全部'
      }))) return
    }
    setExporting(true)
    try {
      const result = await window.moliu.imports.export({ kind: 'topic', format, ids: rows.map((topic) => topic.id) })
      showToast(result.path
        ? { type: 'success', message: `已导出 ${rows.length} 条选题到 ${result.path}` }
        : { type: 'info', message: '已取消导出' })
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    } finally {
      setExporting(false)
    }
  }

  // 本页和任务中心共用补跑入口，两处均以持久化完成事件更新失败项。
  useEffect(() => window.moliu.generation.events(event => {
    if (event.domain !== 'topics' || event.outcome !== 'succeeded' || !event.retryOf) return
    const { taskId, index } = event.retryOf
    setLastFailed(items => items.filter(item => item.taskId !== taskId || item.index !== index))
    void refresh().catch(error => showToast({ type: 'error', message: errorMessage(error) }))
  }), [showToast])

  async function saveIdea(): Promise<void> {
    if (ideaInFlight.current || alreadySaved || loading || invalidFavorites || invalidAccounts) return
    if (inputError || seedKeywords.length !== 1) {
      return showToast({ type: 'error', message: inputError || '一次可保存一个想法，请填写一句主题。' })
    }
    const title = seedKeywords[0]
    const titleField = topicTitleField(schema)
    const fields = Object.fromEntries(schema.map((field) => [field.name, '']))
    fields[titleField] = title
    ideaInFlight.current = true
    setSavingIdea(true)
    try {
      const saved = await window.moliu.topics.save({
        seedKeyword: title, accountIds: [...accountIds], relatedHotIds: [...favoriteIds],
        status: 'draft', source: 'manual', fields
      })
      setTopics((existing) => [saved, ...existing.filter((item) => item.id !== saved.id)])
      // 慢响应不得将已切换的账号、已修改的主题恢复成提交时的状态。
      if (activeDraft.current !== draft) return
      updateDraft({ savedIdeaId: saved.id })
      setListQuery('')
      setAccountFilter('all')
      setView('drafts')
      showToast({ type: 'success', message: '想法已保存到选题草稿，可继续修改或用 AI 扩写' })
    } catch (error) {
      // 另一窗口可能在点击后解锁账号或归档热点。刷新来源，让用户在原输入框中核对。
      if (activeDraft.current === draft) await Promise.allSettled([onRefresh(), refresh()])
      showToast({ type: 'error', message: errorMessage(error) })
    } finally {
      ideaInFlight.current = false
      setSavingIdea(false)
    }
  }

  async function generate(): Promise<void> {
    if (loading || invalidFavorites || invalidAccounts || stream.active) return
    if (inputError) return showToast({ type: 'error', message: inputError })
    if (!seedKeywords.length) return showToast({ type: 'error', message: '请填写热点关键词或主题（每行一个）' })
    if (!models.length) {
      if (draftError) return showToast({ type: 'error', message: draftError })
      // 热点带入、旧草稿可能没有显式账号池。在离开页面前冻结这一次的真实选择。
      try {
        writeTopicDraft(localStorage, currentAccountId, { ...draft, accountIds: [...accountIds] })
      } catch {
        return setDraftError('本地暂存失败，请先保存想法再离开。')
      }
      return onNavigate('providers', { returnTo: 'topics' })
    }
    const target = decodeModelTarget(modelTarget)
    if (!target) return showToast({ type: 'error', message: SELECT_MODEL_MESSAGE })
    if (poolMode === 'exhaustive' && plannedOutputs > 30) {
      const okToRun = await confirm({
        title: '穷举任务较多',
        message: `账号 × 关键词 × 数量 共 ${plannedOutputs} 条任务，将逐条调用模型。确认继续？`,
        confirmLabel: '继续生成'
      })
      if (!okToRun) return
    }
    // 生成开始就切到草稿视图：候选逐个入库、逐个点亮，用户不必等整批结束
    setView('drafts')
    const favoriteList = [...favoriteIds]
    try {
      const result = await stream.run(() => window.moliu.topics.generate({
        accountIds: [...accountIds],
        providerId: target.providerId,
        model: target.modelId,
        seedKeywords,
        mode: poolMode,
        relatedHotFavoriteIds: favoriteList,
        count
      }), { onCandidateComplete: () => { void refresh().catch(() => undefined) } })
      await refresh()
      setLastFailed(result.failed)
      if (result.failed.length) {
        showToast({ type: 'warning', message: `已生成 ${result.topics.length}\u00A0条；${result.failed.length}\u00A0条失败，可在下方逐条重试` })
      } else {
        showToast({ type: 'success', message: `已生成 ${result.topics.length}\u00A0条选题草稿` })
      }
    } catch (error) {
      showToast(isCancelError(error) ? { type: 'info', message: '已取消本次生成' } : { type: 'error', message: errorMessage(error) })
    }
  }

  /** 主进程读取原批次输入，不使用重试时已改过的模型、热点或关键词。 */
  async function retryFailed({ taskId, index }: { taskId?: string; index: number }): Promise<void> {
    if (stream.active || !taskId) return
    try {
      await stream.run(() => window.moliu.generation.retryCandidate({ taskId, index }))
      showToast({ type: 'success', message: `第 ${index} 条已重试成功` })
    } catch (error) {
      showToast(isCancelError(error) ? { type: 'info', message: '已取消重试' } : { type: 'error', message: `重试失败：${errorMessage(error)}` })
    }
  }

  async function saveSchema(next: TopicSchemaField[]): Promise<void> {
    try {
      const saved = await window.moliu.topics.saveSchema(next)
      setSchema(saved)
      setSchemaOpen(false)
      showToast({ type: 'success', message: '新字段已成为后续生成的全局默认' })
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    }
  }

  async function toggleLibrary(topic: Topic): Promise<void> {
    try {
      await window.moliu.topics.setInLibrary(topic.id, !topic.isInLibrary)
      await refresh()
      showToast({ type: 'success', message: topic.isInLibrary ? '已从选题库移除' : '已加入选题库' })
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    }
  }

  async function toggleLocked(topic: Topic): Promise<boolean> {
    try {
      await window.moliu.topics.setLocked(topic.id, topic.status !== 'locked')
      await refresh()
      showToast({ type: 'success', message: topic.status === 'locked' ? '已解锁为草稿' : '已锁定为创作基线' })
      return true
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
      return false
    }
  }

  async function remove(topic: Topic): Promise<void> {
    if (!(await confirm({ title: '删除这个选题？', message: `「${topic.fields['选题主题'] || '未命名选题'}」将被删除。`, danger: true, confirmLabel: '确认' }))) return
    try {
      await window.moliu.topics.remove(topic.id)
      await refresh()
      showToast({ type: 'success', message: '选题已删除' })
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    }
  }

  return (
    <div className="page topics-page">
      <PageHeader
        title="选题生成"
        secondaryActions={<>
          <button className="button secondary" onClick={() => onNavigate('hotspots')}>从热点找选题</button>
          <button className="button secondary" disabled={loading || invalidFavorites || invalidAccounts} onClick={() => setManualOpen(true)}>手动新建</button>
          <details className="topic-page-actions" onBlur={(event) => { const next = event.relatedTarget as HTMLElement | null; if (next && !event.currentTarget.contains(next)) event.currentTarget.open = false }} onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); event.currentTarget.open = false; event.currentTarget.querySelector('summary')?.focus() } }}>
            <summary className="button secondary" aria-label="更多选题操作"><MoreHorizontal size={16} /></summary>
            <div>
              <button className="button ghost compact" disabled={invalidAccounts} onClick={() => setImportOpen(true)}><FileUp size={16} />导入</button>
              <ExportMenu label={`导出当前 ${displayedTopics.length} 条`} disabled={exporting || !displayedTopics.length} onExport={(format) => void exportTopics(format)} />
              <ExportMenu label="导出全部账号…" disabled={exporting || !topics.length} onExport={(format) => void exportTopics(format, true)} />
              <button className="button ghost compact" onClick={() => setSchemaOpen(true)}>配置选题字段</button>
            </div>
          </details>
          {stream.active ? (
            <button className="button danger" onClick={stream.cancel}><X size={16} />取消生成</button>
          ) : (
            <button
              className="button primary"
              disabled={stream.active || loading || Boolean(inputError) || invalidFavorites || invalidAccounts}
              onClick={() => void generate()}
              title={inputError || (!models.length ? MISSING_MODEL_MESSAGE + '，返回后保留输入' : undefined)}
            >
              <Sparkles size={16} />
              {models.length ? `生成 ${plannedOutputs} 条选题` : '用 AI 扩写'}
            </button>
          )}
        </>}
        tabs={
          <div className="topic-tabs workspace-tabs" role="group" aria-label="选题视图">
            <button aria-pressed={view === 'drafts'} onClick={() => setView('drafts')}>
              选题草稿
            </button>
            <button aria-pressed={view === 'library'} onClick={() => setView('library')}>
              我的选题库
            </button>
          </div>
        }
      />

      <div className="topic-studio page-workspace page-workspace-scroll">
      <section className="topic-composer">
        <div className="topic-composer-head">
          <div>
            <h3>{models.length ? '生成配置' : '选题设置'}</h3>
          </div>
        </div>
          <>
            <div className="topic-generation-layout">
              <div className="topic-generation-main">
                {Boolean(lockedAccounts.length || currentAccountId || invalidAccounts) && <div className="field">
                  <span className="field-label">账号定位</span>
                  <div className="topic-account-pool">
                    {lockedAccounts.map((account) => (
                      <label key={account.id} className={accountIds.has(account.id) ? 'selected' : ''}>
                        <input
                          type="checkbox"
                          name="accountPoolId"
                          autoComplete="off"
                          checked={accountIds.has(account.id)}
                          disabled={accountIds.size >= MAX_TOPIC_ACCOUNTS && !accountIds.has(account.id)}
                          onChange={(event) => {
                            const next = new Set(accountIds)
                            if (event.target.checked) next.add(account.id)
                            else next.delete(account.id)
                            updateDraft({ accountIds: [...next] })
                          }}
                        />
                        {account.name}
                      </label>
                    ))}
                    {!accountIds.size && <p className="micro-copy">{currentAccountId && !currentLockedId ? '账号未锁定，使用通用创作' : '通用创作'}</p>}
                    {lockedAccounts.length > MAX_TOPIC_ACCOUNTS && <p className="micro-copy">单次最多选择 {MAX_TOPIC_ACCOUNTS} 个账号。</p>}
                  </div>
                  {invalidAccounts && <p className="inline-alert" role="alert">部分账号已解锁或删除，请核对。
                    <button className="text-button" onClick={() => updateDraft({ accountIds: selectedAccounts.map(item => item.id) })}>移除失效账号</button>
                  </p>}
                </div>}
                <label className="field topic-keyword-field">
                  <span>主题方向</span>
                  <textarea
                    name="seedKeyword"
                    autoComplete="off"
                    value={seedKeyword}
                    onChange={(event) => updateDraft({ seedKeyword: event.target.value })}
                    onKeyDown={(event) => {
                      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                        event.preventDefault()
                        void generate()
                      }
                    }}
                    placeholder="输入主题，每行一个"
                    rows={3}
                  />
                </label>
                <div className="topic-idea-actions">
                  <button className="button secondary compact" disabled={savingIdea || alreadySaved || loading || invalidFavorites || invalidAccounts || !seedKeywords.length || Boolean(inputError)} onClick={() => void saveIdea()}>
                    <Save size={15} />{alreadySaved ? '想法已保存' : savingIdea ? '保存中…' : '先保存想法'}
                  </button>
                  <small>{seedKeywords.length} / {MAX_TOPIC_SEEDS} 个主题</small>
                </div>
                {(draftError || inputError) && <p className="inline-alert" role="alert">{draftError || inputError}</p>}
                {legacySeed && !seedKeyword && !favoriteIds.size && <p className="micro-copy">检测到旧版未归属账号的主题。<button className="text-button" onClick={() => {
                  updateDraft({ seedKeyword: legacySeed, favoriteIds: [] })
                  localStorage.removeItem(LEGACY_TOPIC_SEED)
                  setLegacySeed(null)
                }}>恢复到当前输入框</button></p>}
                {invalidFavorites && <p className="inline-alert" role="alert">部分热点已删除或归档，请核对。
                  <button className="text-button" onClick={() => updateDraft({ ...draft, favoriteIds: selectedFavorites.map(item => item.id) })}>移除失效引用</button>
                </p>}
                <details className="topic-favorites-picker">
                  <summary className="topic-favorites-heading"><FolderHeart size={20} /><strong>关联热点</strong><span>已选 {favoriteIds.size} 条 · 最多 {MAX_TOPIC_FAVORITES} 条</span></summary>
                  {favorites.length ? (
                    <div className="topic-favorite-options">
                      {favorites.map((favorite) => (
                        <label key={favorite.id} className={favoriteIds.has(favorite.id) ? 'selected' : ''}>
                          <input
                            type="checkbox"
                            name="favoriteId"
                            autoComplete="off"
                            checked={favoriteIds.has(favorite.id)}
                            disabled={!favoriteIds.has(favorite.id) && favoriteIds.size >= MAX_TOPIC_FAVORITES}
                            onChange={(event) => {
                              const next = new Set(favoriteIds)
                              if (event.target.checked) next.add(favorite.id)
                              else next.delete(favorite.id)
                              updateDraft({ ...draft, favoriteIds: [...next] })
                            }}
                          />
                          <span className="source-mark" title={favorite.hotItem.sourceTitle}><SourcePlatformIcon source={{ id: favorite.hotItem.source, displayName: favorite.hotItem.sourceTitle }} /></span>
                          <span title={favorite.hotItem.title}>{favorite.accountId && favorite.accountId !== currentAccountId && `[${accounts.find(a => a.id === favorite.accountId)?.name ?? '其他账号'}] `}{favorite.hotItem.title}</span>
                        </label>
                      ))}
                    </div>
                  ) : (
                    <p className="topic-no-favorites">暂无收藏</p>
                  )}
                </details>
              </div>
              {models.length > 0 && <aside className="topic-generation-settings">
                <label className="field">
                  <span>模型选择</span>
                  <Select value={modelTarget} onChange={setModelTarget} placeholder="选择模型" options={models.map(({ provider, model }) => ({ value: encodeModelTarget(provider.id, model.modelId), label: model.displayName, hint: provider.displayName }))} ariaLabel="模型" />
                </label>
                <div className="field topic-count-field">
                  <span className="field-label">生成数量</span>
                  <Segmented ariaLabel="数量" value={String(count)} onChange={(value) => updateDraft({ count: Number(value) })} options={[1, 2, 3, 4, 5].map((value) => ({ value: String(value), label: `${value} 条` }))} />
                </div>
                {(accountIds.size > 1 || seedKeywords.length > 1) && (
                  <div className="field topic-count-field">
                    <span className="field-label">分配方式</span>
                    <Segmented
                      ariaLabel="分配方式"
                      value={poolMode}
                      onChange={(value) => updateDraft({ poolMode: value })}
                      options={[
                        { value: 'round-robin', label: '轮询', title: `轮换搭配账号与关键词，共 ${count} 条` },
                        { value: 'exhaustive', label: '穷举', title: '账号 × 关键词全组合，每组各出 count 条' }
                      ]}
                    />
                  </div>
                )}
              </aside>}
            </div>
            {selectedFavorites.length > 0 && <footer className="topic-compose-footer">
              <details><summary>核对热点来源（缓存快照）</summary>{selectedFavorites.map(favorite => <p key={favorite.id}>{favorite.hotItem.title} · {favorite.hotItem.sourceTitle} · {favorite.hotItem.updateTime || favorite.createdAt}<br />{favorite.hotItem.url}<br />{favorite.hotItem.desc || '无摘要，请核对来源后使用'}</p>)}</details>
            </footer>}
          </>
      </section>

      <div className="topic-results">
      {stream.active && <StreamingPreview progress={stream.progress} content={stream.content} label="正在生成选题…" />}
      {lastFailed.length > 0 && !stream.active && (
        <div className="inline-alert topic-failed-list">
          <p>上批有 {lastFailed.length} 条未成功：</p>
          {lastFailed.map((item) => (
            <span key={item.index}>
              第 {item.index} 条{item.seedKeyword ? `（${item.seedKeyword.slice(0, 20)}）` : ''} {item.message.slice(0, 50)}
              <button className="button ghost compact" disabled={stream.active || !item.taskId} onClick={() => void retryFailed(item)}>重试</button>
            </span>
          ))}
        </div>
      )}

      <section className="topic-wall">
        <header className="topic-wall-head">
          <div className="topic-wall-tools">
            <div className="segmented account-filter" role="group" aria-label="账号筛选">
              <button className={accountFilter === 'all' ? 'active' : ''} onClick={() => setAccountFilter('all')}>全部账号</button>
              <button
                className={accountFilter === 'current' ? 'active' : ''}
                disabled={!currentAccountId}
                title={currentAccountId ? '只看当前账号的选题' : '尚未创建当前账号'}
                onClick={() => setAccountFilter('current')}
              >
                当前账号
              </button>
            </div>
            <label className="search-field topic-wall-search">
              <Search size={16} />
              <input name="topicWallQuery" aria-label="搜索选题" autoComplete="off" value={listQuery} onChange={(event) => setListQuery(event.target.value)} placeholder="搜索选题…" />
            </label>
          </div>
        </header>
        {loading ? (
          /* 首载骨架屏：数据没到之前不显示「空态」，避免误导用户以为数据丢了 */
          <div className="wall-skeleton">
            {[0, 1, 2].map((index) => (
              <div key={index} className="skeleton-card">
                <span className="skeleton skeleton-line" style={{ width: '38%' }} />
                <span className="skeleton skeleton-line" style={{ width: '86%' }} />
                <span className="skeleton skeleton-line" style={{ width: '64%' }} />
              </div>
            ))}
          </div>
        ) : displayedTopics.length ? (
          <div className="topic-card-list">
            <VirtualList
              className="topic-cards"
              items={displayedTopics}
              estimateSize={() => 380}
              renderItem={(topic) => (
                <TopicCard
                  key={topic.id}
                  topic={topic}
                  schema={schema}
                  onNavigate={onNavigate}
                  onEdit={setEditing}
                  onToggleLibrary={() => void toggleLibrary(topic)}
                  onToggleLocked={() => toggleLocked(topic)}
                  onRemove={() => void remove(topic)}
                  onOpenMaterials={() => {
                    localStorage.setItem('moliu:material-related-topic-id', topic.id)
                    onNavigate('materials')
                  }}
                />
              )}
            />
          </div>
        ) : !stream.active && !lastFailed.length && (
          <p className="topic-wall-status micro-copy" role="status">{listQuery || accountFilter === 'current' ? '无匹配选题' : view === 'library' ? '选题库为空' : '暂无选题草稿'}</p>
        )}
      </section>

      </div>
      </div>

      {schemaOpen && (
        <SchemaDialog schema={schema} onClose={() => setSchemaOpen(false)} onSave={saveSchema} showToast={showToast} />
      )}
      {editing && (
        <TopicEditor
          topic={editing}
          onClose={() => setEditing(undefined)}
          onSaved={async () => {
            setEditing(undefined)
            await refresh()
          }}
          showToast={showToast}
        />
      )}
      {ConfirmPortal}
      <ManualTopicDialog
        open={manualOpen}
        schema={schema}
        accounts={selectedAccounts}
        initialTitle={seedKeywords.length === 1 ? seedKeywords[0] : ''}
        relatedHotIds={[...favoriteIds]}
        onClose={() => setManualOpen(false)}
        onSaved={() => { void refresh(); setView('drafts'); setListQuery(''); setAccountFilter('all') }}
        showToast={showToast}
      />
      <ImportDialog
        open={importOpen}
        kind="topic"
        targetFields={schema.map((field) => field.name)}
        associations={{ accountIds: [...accountIds] }}
        targetAccountNames={accounts.filter(account => accountIds.has(account.id)).map(account => account.name)}
        onClose={() => setImportOpen(false)}
        onImported={() => { void refresh(); setView('drafts') }}
        showToast={showToast}
      />
    </div>
  )
}

function TopicCard({
  topic,
  schema,
  onNavigate,
  onEdit,
  onToggleLibrary,
  onToggleLocked,
  onRemove,
  onOpenMaterials
}: {
  topic: Topic
  schema: TopicSchemaField[]
  onNavigate(route: RouteId, params?: Record<string, string>): void
  onEdit(topic: Topic): void
  onToggleLibrary(): void
  onToggleLocked(): Promise<boolean>
  onRemove(): void
  onOpenMaterials(): void
}): React.JSX.Element {
  const [expanded, setExpanded] = useState(false)
  const orderedFields = useMemo(() => {
    const known = schema.map((field) => field.name).filter((name) => name in topic.fields)
    return [...known, ...Object.keys(topic.fields).filter((name) => !known.includes(name))]
  }, [schema, topic.fields])
  const titleField = topic.fields['选题主题'] ? '选题主题' : Object.keys(topic.fields)[0]
  const detailFields = orderedFields.filter((name) => name !== titleField && topic.fields[name]?.trim())
  const visibleFields = expanded ? detailFields : detailFields.slice(0, 4)
  const draftReference = topic.references.find((reference) => reference.sourceStatusSnapshot === 'draft')
  return (
    <article className="topic-card">
      <header>
        <div className="topic-card-badges">
          <span className={`badge topic-status ${topic.status === 'locked' ? 'success' : 'neutral'}`}>
            {topic.status === 'locked' ? <Lock size={16} /> : <LockOpen size={16} />}
            {topic.status === 'locked' ? '已锁定' : '草稿'}
          </span>
          {topic.isInLibrary && <span className="badge primary"><BookmarkCheck size={16} />已入库</span>}
          {topic.assessment && (
            <span
              className="badge neutral topic-assessment"
              title={topic.assessment.reason || '选题三维评估：吸引力 / 差异化 / 可行性'}
            >
              评估 {topic.assessment.appeal}/{topic.assessment.differentiation}/{topic.assessment.feasibility}
            </span>
          )}
          {draftReference && <span className="badge warning">引用草稿账号</span>}
        </div>
        <div className="topic-card-actions">
          <button className="icon-button" title="编辑" aria-label="编辑" onClick={() => onEdit(topic)}><Pencil size={16} /></button>
          <button className="icon-button" title={topic.isInLibrary ? '移出选题库' : '加入选题库'} aria-label={topic.isInLibrary ? '移出选题库' : '加入选题库'} onClick={onToggleLibrary}>
            {topic.isInLibrary ? <BookmarkCheck size={16} /> : <LibraryBig size={16} />}
          </button>
          <button className="icon-button" title={topic.status === 'locked' ? '解锁编辑' : '锁定选题'} aria-label={topic.status === 'locked' ? '解锁编辑' : '锁定选题'} onClick={onToggleLocked}>
            {topic.status === 'locked' ? <LockOpen size={16} /> : <Lock size={16} />}
          </button>
          <button className="icon-button" title="搜集素材" aria-label="搜集素材" onClick={onOpenMaterials}><FolderHeart size={16} /></button>
          <button className="icon-button danger" title="删除" aria-label="删除" onClick={onRemove}><Trash2 size={16} /></button>
        </div>
      </header>
      <div className="topic-card-title">
        <span>TOPIC · V{topic.versionCount}</span>
        <h3>{topic.fields['选题主题'] || Object.values(topic.fields)[0] || '未命名选题'}</h3>
      </div>
      {visibleFields.length > 0 && <dl className="topic-fields">
        {visibleFields.map((name) => (
          <div key={name} className={name === '选题主题' ? 'topic-primary-field' : ''}>
            <dt>{name}</dt><dd>{topic.fields[name]}</dd>
          </div>
        ))}
      </dl>}
      {detailFields.length > 4 && (
        <button className="topic-expand" onClick={() => setExpanded((value) => !value)}>
          {expanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
          {expanded ? '收起字段' : `展开其余 ${detailFields.length - 4}\u00A0个字段`}
        </button>
      )}
      <footer title={`关键词：${topic.seedKeyword}${!topic.importSource ? ` · ${topic.providerId ? `${topic.model || 'AI'} 生成` : '手动创建'}` : ''}`}>
        <SourceBadge source={topic.importSource} />
        {!topic.importSource && <span className="topic-card-meta-detail">{topic.providerId ? `${topic.model || 'AI'} 生成` : '手动创建'}</span>}
        <span className="topic-card-meta-detail">关键词：{topic.seedKeyword}</span>
        {topic.relatedHotIds.length > 0 && <span><Link2 size={16} />{topic.relatedHotIds.length} 条热点引用</span>}
        <span>{formatDate(topic.updatedAt)}</span>
        {topic.status === 'locked' ? <button className="button secondary compact topic-next-step" onClick={() => onNavigate('frameworks', { topicId: topic.id })}>生成框架 →</button> : <button className="button secondary compact topic-next-step" aria-label="锁定并生成框架" title="锁定选题后生成框架" onClick={() => { void (async () => { if (await onToggleLocked()) onNavigate('frameworks', { topicId: topic.id }) })() }}>生成框架 →</button>}
      </footer>
    </article>
  )
}

function SchemaDialog({
  schema,
  onClose,
  onSave,
  showToast
}: {
  schema: TopicSchemaField[]
  onClose(): void
  onSave(fields: TopicSchemaField[]): Promise<void>
  showToast(toast: ToastState): void
}): React.JSX.Element {
  const { confirm, ConfirmPortal } = useConfirm()
  const [fields, setFields] = useState<TopicSchemaField[]>(schema)
  const [saving, setSaving] = useState(false)
  function update(index: number, patch: Partial<TopicSchemaField>): void {
    setFields((current) => current.map((field, currentIndex) => currentIndex === index ? { ...field, ...patch } : field))
  }
  function move(index: number, direction: -1 | 1): void {
    const target = index + direction
    if (target < 0 || target >= fields.length) return
    setFields((current) => {
      const next = [...current]
      const [field] = next.splice(index, 1)
      next.splice(target, 0, field)
      return next.map((item, order) => ({ ...item, sortOrder: order }))
    })
  }
  async function reset(): Promise<void> {
    if (!(await confirm({ title: '恢复默认选题字段？', message: '恢复默认的 7\u00A0个字段，当前自定义字段不会保留。', danger: true, confirmLabel: '确认' }))) return
    setFields(createDefaultTopicSchema())
    showToast({ type: 'success', message: '已恢复默认字段，请保存后生效' })
  }
  return (
    <>
    <ModalBase open onClose={onClose} titleId="topic-schema-title" bare scrollBody className="topic-schema-dialog">
        <header><div><h2 id="topic-schema-title">配置选题字段</h2></div><button className="icon-button" aria-label="关闭" onClick={onClose}><X size={20} /></button></header>
        <div className="topic-schema-list">
          {fields.map((field, index) => (
            <div key={field.id} className="topic-schema-row">
              <strong>{index + 1}</strong>
              <input name="schemaFieldName" aria-label={`第 ${index + 1} 个字段名称`} autoComplete="off" value={field.name} maxLength={50} onChange={(event) => update(index, { name: event.target.value })} />
              <label><input type="checkbox" name="fieldRequired" autoComplete="off" checked={field.required} onChange={(event) => update(index, { required: event.target.checked })} />必填</label>
              <button className="icon-button" aria-label="上移" disabled={index === 0} onClick={() => move(index, -1)}><ChevronUp size={16} /></button>
              <button className="icon-button" aria-label="下移" disabled={index === fields.length - 1} onClick={() => move(index, 1)}><ChevronDown size={16} /></button>
              <button className="icon-button danger" aria-label="删除字段" disabled={fields.length === 1} onClick={() => setFields((current) => current.filter((_, currentIndex) => currentIndex !== index))}><Trash2 size={16} /></button>
            </div>
          ))}
        </div>
        <button className="button ghost compact" disabled={fields.length >= 20} onClick={() => setFields((current) => [...current, { id: crypto.randomUUID(), name: '', required: false, sortOrder: current.length }])}><Plus size={16} />添加字段</button>
        <footer>
          <button className="button ghost" onClick={() => void reset()}><RotateCcw size={16} />恢复默认</button>
          <span />
          <button className="button secondary" onClick={onClose}>取消</button>
          {/* 有空名称的字段不允许保存（存进去生成提示词会输出空标签）；saving 态防双击重复提交 */}
          <button
            className="button primary"
            disabled={saving || fields.some((field) => !field.name.trim())}
            title={fields.some((field) => !field.name.trim()) ? '每个字段都需要名称' : undefined}
            onClick={() => {
              if (saving) return
              setSaving(true)
              Promise.resolve(onSave(fields.map((field) => ({ ...field, name: field.name.trim() })))).finally(() => setSaving(false))
            }}
          >{saving ? '保存中…' : '保存字段'}</button>
        </footer>
    </ModalBase>
    {ConfirmPortal}
    </>
  )
}

function TopicEditor({
  topic,
  onClose,
  onSaved,
  showToast
}: {
  topic: Topic
  onClose(): void
  onSaved(): Promise<void>
  showToast(toast: ToastState): void
}): React.JSX.Element {
  const [fields, setFields] = useState(topic.fields)
  const [saving, setSaving] = useState(false)
  async function save(): Promise<void> {
    setSaving(true)
    try {
      await window.moliu.topics.save({
        id: topic.id,
        seedKeyword: topic.seedKeyword,
        accountIds: topic.accountIds,
        relatedHotIds: topic.relatedHotIds,
        status: topic.status,
        source: 'manual',
        fields,
        providerId: topic.providerId,
        model: topic.model
      })
      await onSaved()
      showToast({ type: 'success', message: '选题已保存为新版本' })
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    } finally {
      setSaving(false)
    }
  }
  return (
    <ModalBase open onClose={onClose} titleId="topic-editor-title" bare scrollBody className="topic-editor-dialog">
        <header><div><h2 id="topic-editor-title">打磨选题草稿</h2></div><button className="icon-button" aria-label="关闭" onClick={onClose}><X size={20} /></button></header>
        <div className="topic-editor-fields">
          {orderTopicDialogFields(Object.keys(fields)).map((name) => (
            <label className={`field ${name === '目标读者' || name === '情绪基调' ? 'topic-editor-half' : ''}`} key={name}><span>{name}</span><textarea name="topicField" autoComplete="off" rows={2} value={fields[name]} onChange={(event) => setFields((current) => ({ ...current, [name]: event.target.value }))} /></label>
          ))}
        </div>
        <footer>{topic.relatedHotIds.length > 0 && <span><Zap size={16} aria-hidden="true" />关联 {topic.relatedHotIds.length} 条热点快照</span>}<button className="button secondary" onClick={onClose}>取消</button><button className="button primary" disabled={saving} onClick={() => void save()}>{saving ? <LoaderCircle size={16} className="spin" /> : <Save size={16} />}保存新版本</button></footer>
    </ModalBase>
  )
}


import { useEffect, useMemo, useRef, useState } from 'react'
import {
  BookmarkCheck,
  ChevronDown,
  ChevronUp,
  FilePenLine,
  FileUp,
  Flame,
  FolderHeart,
  Layers,
  LibraryBig,
  Link2,
  LoaderCircle,
  Lock,
  LockOpen,
  Pencil,
  Plus,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Trash2,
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
import { useDraftState } from '../hooks/useDraftState'
import { availableModels, decodeModelTarget, encodeModelTarget, useModelTarget } from '../lib/models'
import { errorMessage, formatDate, MISSING_MODEL_MESSAGE, SELECT_MODEL_MESSAGE } from '../lib'

type TopicView = 'drafts' | 'library'

/** 热点页「生成选题」带过来的关键词（读取即清除；草稿已有内容时让位） */
function readSeedHandoff(): string {
  try {
    const seed = localStorage.getItem('moliu:topic-seed-keyword')
    if (!seed) return ''
    return seed
  } catch {
    return ''
  }
}

interface TopicsPageProps {
  accounts: AccountProfileSummary[]
  providers: ProviderSummary[]
  currentAccountId?: string
  focusTopicId?: string
  onNavigate(route: RouteId, params?: Record<string, string>): void
  showToast(toast: ToastState): void
}

export function TopicsPage({
  accounts,
  providers,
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
  const [accountIds, setAccountIds] = useState<Set<string>>(() => currentAccountId ? new Set([currentAccountId]) : new Set())
  const [seedKeyword, setSeedKeyword] = useDraftState('topic-seed', readSeedHandoff())
  const [pendingSeed, setPendingSeed] = useState(() => {
    const seed = readSeedHandoff()
    try {
      const draft = localStorage.getItem('moliu:draft:topic-seed')
      const draftLines = (draft ?? '').split('\n').map(line => line.trim()).filter(Boolean)
      return seed && draft && !draftLines.includes(seed) ? seed : ''
    } catch { return '' }
  })
  // 初始化器只读不删（StrictMode 下会双调用，就地删除会丢值），清除放到 useEffect
  const [favoriteIds, setFavoriteIds] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem('moliu:topic-favorite-ids')
      return new Set(raw ? JSON.parse(raw) as string[] : [])
    } catch {
      return new Set()
    }
  })
  const [count, setCount] = useState(3)
  const [poolMode, setPoolMode] = useState<'round-robin' | 'exhaustive'>('round-robin')
  const [lastFailed, setLastFailed] = useState<Array<{ index: number; message: string; accountId?: string; seedKeyword?: string }>>([])
  // 重试需要沿用整批的热点组合：生成时记录，单卡重试时原样带回
  const lastBatchFavoritesRef = useRef<string[]>([])
  const [listQuery, setListQuery] = useState('')
  const [accountFilter, setAccountFilter] = useState<'all' | 'current'>('all')
  const [schemaOpen, setSchemaOpen] = useState(false)
  const [editing, setEditing] = useState<Topic>()
  const [manualOpen, setManualOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [exporting, setExporting] = useState(false)

  // 「收藏」交接标记用完即清；初始化器只负责读
  useEffect(() => { localStorage.removeItem('moliu:topic-favorite-ids'); localStorage.removeItem('moliu:topic-seed-keyword') }, [])

  const lockedAccounts = accounts.filter((account) => account.status === 'locked')
  const models = useMemo(() => availableModels(providers), [providers])
  const [modelTarget, setModelTarget] = useModelTarget(models, undefined, 'topic.generate')

  useEffect(() => {
    setAccountIds((current) => {
      const valid = new Set([...current].filter((id) => lockedAccounts.some((account) => account.id === id)))
      return valid.size === current.size ? current : valid
    })
  }, [currentAccountId, lockedAccounts])

  // 关键词池：每行一个，空行忽略；单行输入行为与旧版完全一致
  const seedKeywords = useMemo(
    () => [...new Set(seedKeyword.split('\n').map((line) => line.trim()).filter(Boolean))].slice(0, 10),
    [seedKeyword]
  )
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
    setFavoriteIds((current) => new Set([...current].filter((id) => nextFavorites.some((favorite) => favorite.id === id))))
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
  const wallQuery = listQuery.trim().toLowerCase()
  const displayedTopics = topics
    .filter((topic) => view === 'library' ? topic.isInLibrary : !topic.isInLibrary)
    .filter((topic) => accountFilter === 'current' ? topic.accountIds.includes(currentAccountId ?? '') : true)
    .filter((topic) => {
      if (!wallQuery) return true
      const title = topic.fields['选题主题'] || Object.values(topic.fields)[0] || ''
      return title.toLowerCase().includes(wallQuery) || topic.seedKeyword.toLowerCase().includes(wallQuery)
    })

  async function exportAll(format: 'json' | 'markdown' = 'json'): Promise<void> {
    if (!topics.length) return showToast({ type: 'info', message: '还没有可导出的选题' })
    setExporting(true)
    try {
      const result = await window.moliu.imports.export({ kind: 'topic', format, ids: topics.map((topic) => topic.id) })
      showToast(result.path
        ? { type: 'success', message: `已导出 ${topics.length} 条选题到 ${result.path}` }
        : { type: 'info', message: '已取消导出' })
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    } finally {
      setExporting(false)
    }
  }

  async function generate(): Promise<void> {
    const target = decodeModelTarget(modelTarget)
    if (!target) return showToast({ type: 'error', message: SELECT_MODEL_MESSAGE })
    if (!seedKeywords.length) return showToast({ type: 'error', message: '请填写热点关键词或主题（每行一个）' })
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
    lastBatchFavoritesRef.current = favoriteList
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

  /** 单卡重试：按失败项当时的账号/关键词分配原位重跑（PRD §4.5） */
  async function retryFailed(failed: { index: number; message: string; accountId?: string; seedKeyword?: string }): Promise<void> {
    if (stream.active || !failed.seedKeyword) return
    const target = decodeModelTarget(modelTarget)
    if (!target) return showToast({ type: 'error', message: SELECT_MODEL_MESSAGE })
    try {
      await stream.run(() => window.moliu.topics.retryOne({
        providerId: target.providerId,
        model: target.modelId,
        accountId: failed.accountId,
        seedKeyword: failed.seedKeyword!,
        relatedHotFavoriteIds: lastBatchFavoritesRef.current
      }))
      await refresh()
      setLastFailed((current) => current.filter((item) => item.index !== failed.index))
      showToast({ type: 'success', message: `第 ${failed.index} 条已重试成功` })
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

  async function toggleLocked(topic: Topic): Promise<void> {
    try {
      await window.moliu.topics.setLocked(topic.id, topic.status !== 'locked')
      await refresh()
      showToast({ type: 'success', message: topic.status === 'locked' ? '已解锁为草稿' : '已锁定为创作基线' })
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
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
        route="topics"
        onNavigate={onNavigate}
        title="选题生成"
        actions={<div className="page-intro-actions">
          <button className="button secondary" onClick={() => setManualOpen(true)}><Plus size={16} />手动新建</button>
          <button className="button secondary" onClick={() => setImportOpen(true)}><FileUp size={16} />导入</button>
          <ExportMenu disabled={exporting || !topics.length} onExport={(format) => void exportAll(format)} />
          <button className="button ghost compact" onClick={() => setSchemaOpen(true)}><FilePenLine size={16} />配置选题字段</button>
        </div>}
      />

      <div className="topic-studio">
      <section className="topic-composer">
        <div className="topic-composer-head">
          <span className="topic-composer-icon" aria-hidden="true"><Layers size={23} /></span>
          <div>
            <h3>开始一个选题批次</h3>
            <span className="topic-schema-note">当前模板 · {schema.length} 个字段</span>
          </div>
        </div>
          <>
            <div className="topic-generation-layout">
              <div className="topic-generation-main">
                <div className="field">
                  <span className="field-label">账号定位<em>{accountIds.size ? `已选 ${accountIds.size} 个，轮换使用` : '不使用账号定位'}</em></span>
                  <div className="topic-account-pool">
                    {lockedAccounts.map((account) => (
                      <label key={account.id} className={accountIds.has(account.id) ? 'selected' : ''}>
                        <input
                          type="checkbox"
                          name="accountPoolId"
                          autoComplete="off"
                          checked={accountIds.has(account.id)}
                          onChange={(event) => setAccountIds((current) => {
                            const next = new Set(current)
                            if (event.target.checked) next.add(account.id)
                            else next.delete(account.id)
                            return next
                          })}
                        />
                        {account.name}
                      </label>
                    ))}
                    {!lockedAccounts.length && <p className="micro-copy">暂无已锁定账号</p>}
                  </div>
                </div>
                <label className="field topic-keyword-field">
                  <span>主题</span>
                  <textarea
                    name="seedKeyword"
                    autoComplete="off"
                    value={seedKeyword}
                    onChange={(event) => setSeedKeyword(event.target.value)}
                    onKeyDown={(event) => {
                      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                        event.preventDefault()
                        void generate()
                      }
                    }}
                    placeholder="每行输入一个关键词"
                    rows={4}
                  />
                </label>
                {pendingSeed && <button className="button secondary compact" onClick={() => {
                  const lines = seedKeyword.split('\n').map(line => line.trim()).filter(Boolean)
                  if (!lines.includes(pendingSeed) && new Set(lines).size >= 10) {
                    showToast({ type: 'error', message: '最多使用 10 个主题，请先调整已有主题' })
                    return
                  }
                  if (!lines.includes(pendingSeed)) setSeedKeyword(`${seedKeyword.trim()}\n${pendingSeed}`.trim())
                  setPendingSeed('')
                }}><Plus size={16} />加入选中的热点</button>}
                <details className="topic-favorites-picker">
                  <summary className="topic-favorites-heading"><FolderHeart size={20} /><strong>关联热点</strong><span>已选 {favoriteIds.size} 条</span></summary>
                  <button className="button ghost compact" onClick={() => onNavigate('hotspots')}>管理收藏</button>
                  {favorites.length ? (
                    <div className="topic-favorite-options">
                      {favorites.map((favorite) => (
                        <label key={favorite.id} className={favoriteIds.has(favorite.id) ? 'selected' : ''}>
                          <input
                            type="checkbox"
                            name="favoriteId"
                            autoComplete="off"
                            checked={favoriteIds.has(favorite.id)}
                            onChange={(event) => setFavoriteIds((current) => {
                              const next = new Set(current)
                              if (event.target.checked) next.add(favorite.id)
                              else next.delete(favorite.id)
                              return next
                            })}
                          />
                          <span className="favorite-source-mark">{favorite.hotItem.sourceTitle.slice(0, 1)}</span>
                          <span>{favorite.hotItem.title}</span>
                        </label>
                      ))}
                    </div>
                  ) : (
                    <p className="topic-no-favorites">暂无收藏</p>
                  )}
                </details>
              </div>
              <aside className="topic-generation-settings">
                <label className="field">
                  <span>模型</span>
                  <Select value={modelTarget} onChange={setModelTarget} placeholder="选择模型" options={models.map(({ provider, model }) => ({ value: encodeModelTarget(provider.id, model.modelId), label: model.displayName, hint: provider.displayName }))} ariaLabel="模型" />
                </label>
                <div className="field topic-count-field topic-quantity-field">
                  <span className="field-label">数量{poolMode === 'exhaustive' && (accountIds.size > 1 || seedKeywords.length > 1) ? '（每组）' : ''}</span>
                  <Segmented ariaLabel="数量" value={String(count)} onChange={(value) => setCount(Number(value))} options={[1, 2, 3, 4, 5].map((value) => ({ value: String(value), label: `${value} 条` }))} />
                </div>
                {(accountIds.size > 1 || seedKeywords.length > 1) && (
                  <div className="field topic-count-field">
                    <span className="field-label">分配方式</span>
                    <Segmented
                      ariaLabel="分配方式"
                      value={poolMode}
                      onChange={(value) => setPoolMode(value)}
                      options={[
                        { value: 'round-robin', label: '轮询', title: `轮换搭配账号与关键词，共 ${count} 条` },
                        { value: 'exhaustive', label: '穷举', title: '账号 × 关键词全组合，每组各出 count 条' }
                      ]}
                    />
                  </div>
                )}
                <div className="topic-template-summary">
                  <span>输出模板</span>
                  <strong>{schema.length} 个字段</strong>
                  <button className="button ghost compact" onClick={() => setSchemaOpen(true)}>编辑模板</button>
                </div>
              </aside>
            </div>
            <footer className="topic-compose-footer">
              <span><Link2 size={16} />{selectedFavorites.length} 条热点</span>
              {selectedFavorites.length > 0 && <details><summary>核对热点来源（缓存快照）</summary>{selectedFavorites.map(favorite => <p key={favorite.id}>{favorite.hotItem.title} · {favorite.hotItem.sourceTitle} · {favorite.hotItem.updateTime || favorite.createdAt}<br />{favorite.hotItem.url}<br />{favorite.hotItem.desc || '无摘要，请核对来源后使用'}</p>)}</details>}
              {stream.active ? (
                <button className="button danger" onClick={stream.cancel}><X size={16} />取消生成</button>
              ) : (
                <button
                  className="button primary"
                  disabled={stream.active || !models.length}
                  onClick={() => void generate()}
                  title={stream.active ? '正在生成中，请等本批结束' : !models.length ? MISSING_MODEL_MESSAGE : undefined}
                >
                  <Sparkles size={16} />
                  {`生成 ${plannedOutputs} 条选题`}
                </button>
              )}
            </footer>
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
              <button className="button ghost compact" disabled={stream.active || !item.seedKeyword} onClick={() => void retryFailed(item)}>重试</button>
            </span>
          ))}
        </div>
      )}

      <section className="topic-wall">
        <header className="topic-wall-head">
          <div className="topic-tabs">
            <button className={view === 'drafts' ? 'active' : ''} onClick={() => setView('drafts')}>
              <FilePenLine size={16} />选题草稿 <small>{topics.filter((topic) => !topic.isInLibrary).length}</small>
            </button>
            <button className={view === 'library' ? 'active' : ''} onClick={() => setView('library')}>
              <LibraryBig size={16} />我的选题库 <small>{topics.filter((topic) => topic.isInLibrary).length}</small>
            </button>
          </div>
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
              <input name="topicWallQuery" autoComplete="off" value={listQuery} onChange={(event) => setListQuery(event.target.value)} placeholder="搜索选题…" />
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
                  onToggleLocked={() => void toggleLocked(topic)}
                  onRemove={() => void remove(topic)}
                  onOpenMaterials={() => {
                    localStorage.setItem('moliu:material-related-topic-id', topic.id)
                    onNavigate('materials')
                  }}
                />
              )}
            />
          </div>
        ) : (
          <div className="large-empty topic-empty">
            {view === 'drafts' ? <Sparkles size={34} /> : <LibraryBig size={34} />}
            <h3>{view === 'drafts' ? (listQuery ? '没有匹配的选题' : '还没有选题草稿') : (listQuery ? '没有匹配的选题' : '选题库还是空的')}</h3>
            {!listQuery && view === 'drafts' && (
              <div className="article-empty-actions">
                <button className="button secondary" onClick={() => onNavigate('hotspots')}><Flame size={16} />从热点找选题</button>
                <button className="button secondary" onClick={() => setManualOpen(true)}><Plus size={16} />手动新建</button>
                <button className="button secondary" onClick={() => setImportOpen(true)}><FileUp size={16} />导入</button>
              </div>
            )}
          </div>
        )}
      </section>

      </div>
      </div>

      {schemaOpen && (
        <SchemaDialog schema={schema} onClose={() => setSchemaOpen(false)} onSave={saveSchema} />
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
        accountId={[...accountIds][0]}
        onClose={() => setManualOpen(false)}
        onSaved={() => { void refresh(); setView('drafts') }}
        showToast={showToast}
      />
      <ImportDialog
        open={importOpen}
        kind="topic"
        targetFields={schema.map((field) => field.name)}
        associations={{ accountId: [...accountIds][0] }}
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
  onToggleLocked(): void
  onRemove(): void
  onOpenMaterials(): void
}): React.JSX.Element {
  const [expanded, setExpanded] = useState(false)
  const orderedFields = useMemo(() => {
    const known = schema.map((field) => field.name).filter((name) => name in topic.fields)
    return [...known, ...Object.keys(topic.fields).filter((name) => !known.includes(name))]
  }, [schema, topic.fields])
  const titleField = topic.fields['选题主题'] ? '选题主题' : Object.keys(topic.fields)[0]
  const detailFields = orderedFields.filter((name) => name !== titleField)
  const visibleFields = expanded ? detailFields : detailFields.slice(0, 4)
  const draftReference = topic.references.find((reference) => reference.sourceStatusSnapshot === 'draft')
  return (
    <article className="topic-card">
      <header>
        <div className="topic-card-badges">
          <span className={`badge ${topic.status === 'locked' ? 'success' : 'neutral'}`}>
            {topic.status === 'locked' ? <Lock size={16} /> : <LockOpen size={16} />}
            {topic.status === 'locked' ? '已锁定' : '草稿'}
          </span>
          {topic.isInLibrary && <span className="badge primary"><BookmarkCheck size={16} />已入库</span>}
          {topic.assessment && (
            <span
              className="badge neutral"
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
      <dl className="topic-fields">
        {visibleFields.map((name) => (
          <div key={name} className={name === '选题主题' ? 'topic-primary-field' : ''}>
            <dt>{name}</dt><dd>{topic.fields[name] || '—'}</dd>
          </div>
        ))}
      </dl>
      {topic.status === 'locked' && <button className="button primary topic-next-step" onClick={() => onNavigate('frameworks', { topicId: topic.id })}><Sparkles size={16} />生成框架→</button>}
      {topic.status !== 'locked' && (
        <button
          className="button primary topic-next-step"
          onClick={() => { onToggleLocked(); onNavigate('frameworks', { topicId: topic.id }) }}
        >
          <Lock size={16} />锁定并生成框架→
        </button>
      )}
      {detailFields.length > 4 && (
        <button className="topic-expand" onClick={() => setExpanded((value) => !value)}>
          {expanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
          {expanded ? '收起字段' : `展开其余 ${detailFields.length - 4}\u00A0个字段`}
        </button>
      )}
      <footer>
        <SourceBadge source={topic.importSource} />
        {!topic.importSource && <span>{topic.providerId ? `${topic.model || 'AI'} 生成` : '手动创建'}</span>}
        <span>关键词：{topic.seedKeyword}</span>
        <span><Link2 size={16} />{topic.relatedHotIds.length} 条热点引用</span>
        <span>{formatDate(topic.updatedAt)}</span>
      </footer>
    </article>
  )
}

function SchemaDialog({
  schema,
  onClose,
  onSave
}: {
  schema: TopicSchemaField[]
  onClose(): void
  onSave(fields: TopicSchemaField[]): Promise<void>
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
  }
  return (<>
    <ModalBase open onClose={onClose} titleId="topic-schema-title" bare scrollBody className="topic-schema-dialog">
        <header><div><h2 id="topic-schema-title"><span className="topic-schema-icon" aria-hidden="true"><Layers size={22} /></span>配置选题字段</h2></div><button className="icon-button" aria-label="关闭" onClick={onClose}><X size={20} /></button></header>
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
  </>)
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
        <header><div><h2 id="topic-editor-title"><span className="topic-schema-icon" aria-hidden="true"><FilePenLine size={22} /></span>打磨选题草稿</h2></div><button className="icon-button" aria-label="关闭" onClick={onClose}><X size={20} /></button></header>
        <div className="topic-editor-fields">
          {Object.entries(fields).map(([name, value]) => (
            <label className="field" key={name}><span>{name}</span><textarea name="topicField" autoComplete="off" rows={name === '选题主题' ? 2 : 3} value={value} onChange={(event) => setFields((current) => ({ ...current, [name]: event.target.value }))} /></label>
          ))}
        </div>
        <footer><span>{topic.relatedHotIds.length > 0 ? `关联 ${topic.relatedHotIds.length} 条热点快照` : ''}</span><button className="button secondary" onClick={onClose}>取消</button><button className="button primary" disabled={saving} onClick={() => void save()}>{saving ? <LoaderCircle size={16} className="spin" /> : <Save size={16} />}保存新版本</button></footer>
    </ModalBase>
  )
}


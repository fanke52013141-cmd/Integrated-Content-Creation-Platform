import { MaterialContextPreview } from '../components/MaterialContextPreview'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle, Check, ChevronDown, ChevronUp, FilePenLine, FileUp, LoaderCircle,
  Lock, LockOpen, Pencil, PenLine, Plus, Save, Sparkles, Trash2, WandSparkles, X
} from 'lucide-react'
import type {
  AccountProfileSummary, Framework, FrameworkResearchStatus, FrameworkSection, FrameworkTemplate, FrameworkVersion, Material, ProviderSummary, SkillRoundTrace, Topic
} from '../../../shared/contracts'
import type { RouteId } from '../components/Layout'
import type { ToastState } from '../components/Toast'
import { useConfirm } from '../components/useConfirm'
import { ModalBase } from '../components/ModalBase'
import { Select } from '../components/Select'
import { VirtualList } from '../components/VirtualList'
import { StreamingPreview } from '../components/StreamingPreview'
import { PageHeader } from '../components/PageHeader'
import { ExportMenu } from '../components/ExportMenu'
import { ImportDialog } from '../components/ImportDialog'
import { Segmented } from '../components/Segmented'
import { SourceBadge } from '../components/SourceBadge'
import { MaterialPicker } from '../components/MaterialPicker'
import { useGenerationStream, isCancelError } from '../hooks/useGenerationStream'
import { useDraftSelection, useDraftState } from '../hooks/useDraftState'
import { resolveAccountSelection } from '../../../shared/creation-state'
import { availableModels, decodeModelTarget, encodeModelTarget, useModelTarget } from '../lib/models'
import { errorMessage, formatDate, MISSING_MODEL_MESSAGE, SELECT_MODEL_MESSAGE } from '../lib'

interface FrameworksPageProps {
  accounts: AccountProfileSummary[]
  providers: ProviderSummary[]
  currentAccountId?: string
  onNavigate(route: RouteId, params?: Record<string, string>): void
  focusTopicId?: string
  showToast(toast: ToastState): void
}

export function FrameworksPage({
  accounts, providers, currentAccountId, onNavigate, focusTopicId, showToast
}: FrameworksPageProps): React.JSX.Element {
  const { confirm, ConfirmPortal } = useConfirm()
  const stream = useGenerationStream('frameworks')
  const [templates, setTemplates] = useState<FrameworkTemplate[]>([])
  const [frameworks, setFrameworks] = useState<Framework[]>([])
  const [topics, setTopics] = useState<Topic[]>([])
  const [materials, setMaterials] = useState<Material[]>([])
  const [templateId, setTemplateId] = useState('')
  const [topicId, setTopicId] = useState('')
  const [accountId, setAccountId] = useState(currentAccountId ?? '')
  // 与文章页同理：去素材库补完素材回来，勾选仍要在（refresh 里会洗掉已删除的 id）
  const [materialIds, setMaterialIds] = useDraftSelection('framework-materials')
  const [manualTopic, setManualTopic] = useDraftState('framework-topic')
  const [count, setCount] = useState(3)
  // 深度预研默认开启：已配搜索模型时先抓取选题相关公开资料再生成框架，未配置则自动跳过
  const [research, setResearch] = useState(true)
  // 框架多轮对抗查证 Skill：初版骨架 → 毒舌挑刺与素材核对 → 重构框架（默认关闭，重头文章按需开启）
  const [useSkill, setUseSkill] = useState(false)
  const [lastFailed, setLastFailed] = useState<Array<{ index: number; message: string }>>([])
  const [lastResearch, setLastResearch] = useState<FrameworkResearchStatus>()
  const [lastSkillTrace, setLastSkillTrace] = useState<SkillRoundTrace[]>()
  const [templateEditor, setTemplateEditor] = useState<FrameworkTemplate | 'new'>()
  const [editing, setEditing] = useState<Framework>()
  const [manualCreating, setManualCreating] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [loading, setLoading] = useState(true)
  const [accountFilter, setAccountFilter] = useState<'all' | 'current'>('all')

  const models = useMemo(() => availableModels(providers), [providers])
  const accountInitialized = useRef(false)
  const topicInitialized = useRef(false)
  const [modelTarget, setModelTarget] = useModelTarget(models, undefined, 'framework.generate')
  const usableMaterials = useMemo(() => materials.filter((material) => material.kind !== 'image'), [materials])
  const selectedTemplate = templates.find((template) => template.id === templateId)

  async function refresh(): Promise<void> {
    const [nextTemplates, nextFrameworks, nextTopics, nextMaterials] = await Promise.all([
      window.moliu.frameworks.listTemplates(), window.moliu.frameworks.list(),
      window.moliu.topics.list(), window.moliu.materials.list()
    ])
    setTemplates(nextTemplates); setFrameworks(nextFrameworks); setTopics(nextTopics); setMaterials(nextMaterials)
    if (focusTopicId && nextTopics.some((t) => t.id === focusTopicId)) {
      topicInitialized.current = true
      setTopicId(focusTopicId)
    } else if (!topicInitialized.current) {
      const lockedTopic = nextTopics.find((topic) => topic.status === 'locked' && (!currentAccountId || topic.accountIds.includes(currentAccountId)))
        ?? nextTopics.find((topic) => topic.status === 'locked')
      topicInitialized.current = true
      if (lockedTopic) setTopicId(lockedTopic.id)
    }
    setTemplateId((current) => nextTemplates.some((item) => item.id === current)
      ? current : nextTemplates.find((item) => item.isDefault)?.id ?? nextTemplates[0]?.id ?? '')
    setMaterialIds((current) => new Set([...current].filter((id) => nextMaterials.some((item) => item.id === id && item.kind !== 'image'))))
  }

  useEffect(() => { void refresh().catch((error) => showToast({ type: 'error', message: errorMessage(error) })).finally(() => setLoading(false)) }, [])
  useEffect(() => {
    // 只在首次拿到账号列表时补默认值；用户主动选「不使用账号定位」后必须保持为空
    const next = resolveAccountSelection({ current: accountId, accounts, currentAccountId, initialized: accountInitialized.current })
    accountInitialized.current = next.initialized
    if (next.accountId !== accountId) setAccountId(next.accountId)
  }, [accounts, accountId, currentAccountId])

  useEffect(() => { if (focusTopicId) setTopicId(focusTopicId) }, [focusTopicId])

  async function exportAll(format: 'json' | 'markdown' = 'json'): Promise<void> {
    if (!frameworks.length) return showToast({ type: 'info', message: '还没有可导出的框架' })
    setExporting(true)
    try {
      const result = await window.moliu.imports.export({ kind: 'framework', format, ids: frameworks.map((framework) => framework.id) })
      showToast(result.path
        ? { type: 'success', message: `已导出 ${frameworks.length} 个框架到 ${result.path}` }
        : { type: 'info', message: '已取消导出' })
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    } finally {
      setExporting(false)
    }
  }

  async function generate(): Promise<void> {
    const target = decodeModelTarget(modelTarget)
    if (!templateId) return showToast({ type: 'error', message: '请选择框架模板' })
    if (!topicId && !manualTopic.trim()) return showToast({ type: 'error', message: '请选择选题，或填写框架主题' })
    if (!target) return showToast({ type: 'error', message: SELECT_MODEL_MESSAGE })
    setLastResearch(undefined)
    setLastSkillTrace(undefined)
    try {
      const result = await stream.run(() => window.moliu.frameworks.generate({
        templateId, topicId: topicId || undefined, accountId: accountId || undefined,
        materialIds: [...materialIds], manualTopic: manualTopic.trim() || undefined,
        providerId: target.providerId, model: target.modelId, count, research, useSkill
      }), { onCandidateComplete: () => { void refresh().catch(() => undefined) } })
      await refresh()
      setLastFailed(result.failed)
      setLastResearch(result.research)
      setLastSkillTrace(result.skillTrace)
      if (result.failed.length) showToast({ type: 'warning', message: `已生成 ${result.frameworks.length}\u00A0个框架；${result.failed.length}\u00A0个失败，可在下方逐个重试` })
      else showToast({ type: 'success', message: `已生成 ${result.frameworks.length}\u00A0个可编辑框架` })
    } catch (error) {
      showToast(isCancelError(error) ? { type: 'info', message: '已取消本次生成' } : { type: 'error', message: errorMessage(error) })
    }
  }

  /** 单个失败候选重试：沿用当次面板输入原位重跑（count=1） */
  async function retryFailed(): Promise<void> {
    const target = decodeModelTarget(modelTarget)
    if (!templateId || !target || stream.active) return
    if (!topicId && !manualTopic.trim()) return showToast({ type: 'error', message: '请选择选题，或填写框架主题' })
    try {
      await stream.run(() => window.moliu.frameworks.retryOne({
        templateId, topicId: topicId || undefined, accountId: accountId || undefined,
        materialIds: [...materialIds], manualTopic: manualTopic.trim() || undefined,
        providerId: target.providerId, model: target.modelId, research, useSkill
      }))
      await refresh()
      setLastFailed([])
      showToast({ type: 'success', message: '失败候选已重试成功' })
    } catch (error) {
      showToast(isCancelError(error) ? { type: 'info', message: '已取消重试' } : { type: 'error', message: `重试失败：${errorMessage(error)}` })
    }
  }

  async function toggleLocked(framework: Framework): Promise<boolean> {
    if (framework.status !== 'locked' && !framework.sections.some((section) => section.content.trim())) {
      showToast({ type: 'warning', message: '空白框架需先填写章节内容后再锁定' })
      return false
    }
    try {
      await window.moliu.frameworks.setLocked(framework.id, framework.status !== 'locked')
      await refresh()
      showToast({ type: 'success', message: framework.status === 'locked' ? '已恢复为草稿' : '已锁定框架版本' })
      return true
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
      return false
    }
  }
  async function remove(framework: Framework): Promise<void> {
    if (!(await confirm({ title: '删除这个内容框架？', message: '其本地版本记录会一并删除。', danger: true, confirmLabel: '确认' }))) return
    try { await window.moliu.frameworks.remove(framework.id); await refresh(); showToast({ type: 'success', message: '内容框架已删除' }) }
    catch (error) { showToast({ type: 'error', message: errorMessage(error) }) }
  }

  // 手动新建：不依赖模型，按模板立一个空白骨架，内容在编辑器里慢慢填
  async function createManual(topic: string, sectionNames: string[]): Promise<void> {
    const template = selectedTemplate ?? templates.find((item) => item.isDefault) ?? templates[0]
    try {
      const framework = await window.moliu.frameworks.save({
        topicId: topicId || undefined, materialIds: [...materialIds], templateId: template?.id, manualTopic: topic.trim(),
        status: 'draft', accountId: accountId || undefined,
        sections: sectionNames.map((name) => ({ name, content: '' }))
      })
      await refresh()
      setManualCreating(false)
      showToast({ type: 'success', message: '空白框架已创建，点击卡片上的铅笔开始填写各章节' })
      setEditing(framework)
    } catch (error) { showToast({ type: 'error', message: errorMessage(error) }) }
  }

  return <div className="page frameworks-page">
    <PageHeader
      title="内容框架"
      actions={<div className="page-intro-actions">
        <button className="button secondary" onClick={() => setTemplateEditor(selectedTemplate ?? 'new')}>编辑模板</button>
        <button className="button secondary" onClick={() => setManualCreating(true)}>手动新建</button>
          <div className="inline-action-group"><button className="button ghost compact" onClick={() => setImportOpen(true)}><FileUp size={16} />导入</button><ExportMenu disabled={exporting || !frameworks.length} onExport={(format) => void exportAll(format)} /></div>
        <button className="button primary" disabled={stream.active || !models.length} onClick={() => void generate()} title={!models.length ? MISSING_MODEL_MESSAGE : undefined}>
          {stream.active ? <LoaderCircle size={16} className="spin" /> : <Sparkles size={16} />}
          {stream.active ? '正在生成…' : '生成框架'}
        </button>
      </div>}
    />

    <div className="framework-studio-layout page-workspace">
    <section className="framework-composer">
      <header><div><h3>生成设置</h3></div><span>{selectedTemplate ? `${selectedTemplate.sections.length}\u00A0个章节` : '选择模板'}</span></header>
      <div className="framework-compose-grid">
        <label className="field"><span>框架模板</span><Select value={templateId} onChange={setTemplateId} placeholder="选择模板" options={templates.map((template) => ({ value: template.id, label: template.name, hint: template.isDefault ? '默认' : undefined }))} ariaLabel="框架模板" /></label>
        <label className="field"><span>账号定位（可选）</span><Select value={accountId} onChange={setAccountId} placeholder="不使用账号定位" options={[{ value: '', label: '不使用账号定位' }, ...accounts.map((account) => ({ value: account.id, label: account.name, hint: account.status === 'draft' ? '草稿' : undefined }))]} ariaLabel="账号定位" /></label>
        <label className="field"><span>选题（可选）</span><Select value={topicId} onChange={setTopicId} placeholder="不关联选题" options={[{ value: '', label: '不关联选题' }, ...topics.map((topic) => ({ value: topic.id, label: topic.fields['选题主题'] || topic.seedKeyword }))]} ariaLabel="选题" /></label>
      </div>
      <label className="field framework-topic-field"><span>补充主题（未选选题时必填）</span><textarea name="manualTopic" autoComplete="off" rows={2} maxLength={2000} value={manualTopic} onChange={(event) => setManualTopic(event.target.value)} onKeyDown={(event) => { if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); void generate() } }} placeholder="例如：为什么创作者应该先写框架，再写正文？（Ctrl+Enter 直接生成）" /></label>
      {topicId && <section className="editorial-input-summary"><div className="inline-section-heading">核对选题输入</div>{Object.entries(topics.find(topic => topic.id === topicId)?.fields ?? {}).map(([name, value]) => <p key={name}><strong>{name}</strong>：{value}</p>)}</section>}
      <MaterialPicker
        materials={usableMaterials}
        selected={materialIds}
        onToggle={(id, checked) => setMaterialIds((current) => {
          const next = new Set(current)
          checked ? next.add(id) : next.delete(id)
          return next
        })}
        onNavigate={onNavigate}
      />
      <MaterialContextPreview ids={materialIds} query={topics.find(topic => topic.id === topicId)?.seedKeyword ?? manualTopic} baseText={manualTopic} providerId={decodeModelTarget(modelTarget)?.providerId} model={decodeModelTarget(modelTarget)?.modelId} />
      <section className="framework-advanced">
        <h3>模型与生成选项</h3>
        <label className="field"><span>连接与模型</span><Select value={modelTarget} onChange={setModelTarget} placeholder="选择模型" options={[{ value: '', label: '选择模型' }, ...models.map(({ provider, model }) => ({ value: encodeModelTarget(provider.id, model.modelId), label: model.displayName, hint: provider.displayName }))]} ariaLabel="连接与模型" /></label>
      <footer>
        <div className="field framework-count"><span className="field-label">数量</span><Segmented ariaLabel="生成数量" value={String(count)} onChange={(value) => setCount(Number(value))} options={[1, 2, 3].map((value) => ({ value: String(value), label: `${value} 个` }))} /></div>
        <label className="field framework-research"><span className="field-label">深度预研</span><span className="check-line"><input type="checkbox" checked={research} onChange={(event) => setResearch(event.target.checked)} />先联网抓取选题相关资料再生成（未配搜索模型时自动跳过）</span></label>
        <label className="field framework-research"><span className="field-label">多轮对抗 Skill</span><span className="check-line"><input type="checkbox" checked={useSkill} onChange={(event) => setUseSkill(event.target.checked)} />初版骨架后自动挑刺并结合素材重构（更深更锋利，多耗 1~2 次调用）</span></label>
        <button className="button ghost compact" onClick={() => setTemplateEditor('new')}><Plus size={16} />新建模板</button>
      </footer>
      </section>
    </section>

    <section className="framework-wall">
      {stream.active && <StreamingPreview progress={stream.progress} content={stream.content} label="正在生成框架…" />}
      {lastResearch && (
        <p className={`inline-alert ${lastResearch.status === 'used' ? 'success' : ''}`} role="status">
          {lastResearch.status === 'used' ? <Check size={16} /> : <AlertTriangle size={16} />}
          {lastResearch.message}
        </p>
      )}
      {lastSkillTrace && lastSkillTrace.length > 0 && (
        <section className="editorial-input-summary">
          <div className="inline-section-heading">框架多轮对抗 Skill 轨迹（{lastSkillTrace.length} 步）</div>
          {lastSkillTrace.map((step, index) => <p key={index}><strong>{step.phase}</strong>：{step.summary}</p>)}
        </section>
      )}
      {lastFailed.length > 0 && !stream.active && (
        <p className="inline-alert">
          上批有 {lastFailed.length} 个未成功：{lastFailed.map((item) => `第 ${item.index} 个 ${item.message.slice(0, 50)}`).join('；')}
          <button className="button ghost compact" onClick={() => void retryFailed()}>按当前输入重试一个</button>
        </p>
      )}
      <header><div><h3>框架预览 <small>{frameworks.length}</small></h3></div><div className="segmented account-filter" role="group" aria-label="账号筛选"><button className={accountFilter === 'all' ? 'active' : ''} onClick={() => setAccountFilter('all')}>全部账号</button><button className={accountFilter === 'current' ? 'active' : ''} disabled={!currentAccountId} title={currentAccountId ? '只看当前账号的框架' : '尚未创建当前账号'} onClick={() => setAccountFilter('current')}>当前账号</button></div></header>
      {loading ? (
        /* 首载骨架屏：数据没到之前不显示「空态」，避免误导用户以为数据丢了 */
        <div className="wall-skeleton">
          {[0, 1, 2].map((index) => (
            <div key={index} className="skeleton-card">
              <span className="skeleton skeleton-line" style={{ width: '42%' }} />
              <span className="skeleton skeleton-line" style={{ width: '88%' }} />
              <span className="skeleton skeleton-line" style={{ width: '70%' }} />
            </div>
          ))}
        </div>
      ) : (() => {
        const displayed = accountFilter === 'current' ? frameworks.filter((framework) => framework.accountId === currentAccountId) : frameworks
        if (!frameworks.length) {
          return (
            <div className="large-empty">
              <WandSparkles size={34} />
              <h3>还没有内容框架</h3>
              <div className="article-empty-actions">
                <button className="button secondary" onClick={() => onNavigate('topics')}><Sparkles size={16} />先去选题</button>
                <button className="button secondary" onClick={() => setManualCreating(true)}><PenLine size={16} />手动新建框架</button>
                <button className="button secondary" onClick={() => setImportOpen(true)}><FileUp size={16} />导入框架</button>
              </div>
            </div>
          )
        }
        if (!displayed.length) {
          return (
            <div className="large-empty">
              <WandSparkles size={30} />
              <h3>当前账号下还没有框架</h3>
              <p className="micro-copy">切换到「全部账号」查看已有的 {frameworks.length} 个框架。</p>
            </div>
          )
        }
        return (
          <div className="framework-card-grid"><VirtualList className="framework-cards" items={displayed} estimateSize={() => 320} renderItem={(framework) => <FrameworkCard key={framework.id} framework={framework} onNavigate={onNavigate} onEdit={() => setEditing(framework)} onToggleLock={() => toggleLocked(framework)} onRemove={() => void remove(framework)} />} /></div>
        )
      })()}
    </section>
    </div>
    {templateEditor && <TemplateDialog template={templateEditor === 'new' ? undefined : templateEditor} templates={templates} onClose={() => setTemplateEditor(undefined)} onSaved={async () => { setTemplateEditor(undefined); await refresh() }} showToast={showToast} />}
    {manualCreating && <ManualFrameworkDialog templates={templates} initialTemplateId={templateId} onClose={() => setManualCreating(false)} onCreate={createManual} />}
    {editing && <FrameworkEditor framework={editing} onClose={() => setEditing(undefined)} onSaved={async () => { setEditing(undefined); await refresh() }} showToast={showToast} />}
    <ImportDialog
      open={importOpen}
      kind="framework"
      associations={{ accountId: accountId || undefined, topicId: topicId || undefined }}
      onClose={() => setImportOpen(false)}
      onImported={() => { void refresh() }}
      showToast={showToast}
    />
    {ConfirmPortal}
  </div>
}

function FrameworkCard({ framework, onNavigate, onEdit, onToggleLock, onRemove }: { framework: Framework; onNavigate(route: RouteId, params?: Record<string, string>): void; onEdit(): void; onToggleLock(): Promise<boolean>; onRemove(): void }): React.JSX.Element {
  const hasDraftReference = framework.references.some((reference) => reference.sourceStatusSnapshot === 'draft')
  const goWrite = (): void => {
    if (framework.status === 'locked') {
      onNavigate('articles', { frameworkId: framework.id })
      return
    }
    void onToggleLock().then((ok) => { if (ok) onNavigate('articles', { frameworkId: framework.id }) })
  }
  return <article className="framework-card"><header><div className="framework-card-badges"><span className={`badge ${framework.status === 'locked' ? 'success' : 'neutral'}`}>{framework.status === 'locked' ? <Lock size={16} /> : <FilePenLine size={16} />}{framework.status === 'locked' ? '已锁定' : '草稿'}</span>{hasDraftReference && <span className="badge warning">引用草稿</span>}</div><div><button className="icon-button" title="编辑" aria-label="编辑" onClick={onEdit}><Pencil size={16} /></button><button className="icon-button" title={framework.status === 'locked' ? '解锁' : '锁定'} aria-label={framework.status === 'locked' ? '解锁' : '锁定'} onClick={() => void onToggleLock()}>{framework.status === 'locked' ? <LockOpen size={16} /> : <Lock size={16} />}</button><button className="icon-button danger" title="删除" aria-label="删除" onClick={onRemove}><Trash2 size={16} /></button></div></header><div className="framework-card-title"><span>框架 · V{framework.versionCount}</span><h3>{framework.importSource ? framework.manualTopic : (framework.sections[0]?.content || framework.manualTopic || '未命名框架')}</h3></div><div className="framework-section-preview">{framework.sections.slice(1, 4).map((section) => <p key={section.name}><strong>{section.name}</strong>{section.content}</p>)}</div><footer><SourceBadge source={framework.importSource} />{!framework.importSource && <span>{framework.model || '手动'} </span>}<span>{framework.materialIds.length} 条素材</span><span>{formatDate(framework.updatedAt)}</span><button className="button secondary compact framework-next-step" title={framework.status === 'locked' ? undefined : '自动锁定框架并进入文章创作'} onClick={goWrite}>写文章→</button></footer></article>
}

function ManualFrameworkDialog({ templates, initialTemplateId, onClose, onCreate }: { templates: FrameworkTemplate[]; initialTemplateId: string; onClose(): void; onCreate(topic: string, sectionNames: string[]): Promise<void> }): React.JSX.Element {
  const fallbackTemplate = templates.find((item) => item.id === initialTemplateId) ?? templates.find((item) => item.isDefault) ?? templates[0]
  const [topic, setTopic] = useState('')
  const [templateId, setTemplateId] = useState(fallbackTemplate?.id ?? '')
  const [sections, setSections] = useState<string[]>(fallbackTemplate?.sections ?? ['标题', '开头', '论点一', '论点二', '论点三', '结尾'])
  const [saving, setSaving] = useState(false)
  function applyTemplate(nextId: string): void {
    setTemplateId(nextId)
    const next = templates.find((item) => item.id === nextId)
    if (next) setSections(next.sections)
  }
  function move(index: number, direction: -1 | 1): void {
    const target = index + direction; if (target < 0 || target >= sections.length) return
    setSections((current) => { const next = [...current]; const [item] = next.splice(index, 1); next.splice(target, 0, item); return next })
  }
  const cleaned = sections.map((item) => item.trim()).filter(Boolean)
  const valid = Boolean(topic.trim()) && cleaned.length === sections.length && cleaned.length > 0 && new Set(cleaned).size === cleaned.length
  async function save(): Promise<void> { setSaving(true); try { await onCreate(topic, cleaned) } finally { setSaving(false) } }
  return <ModalBase open onClose={onClose} titleId="framework-manual-title" bare scrollBody className="framework-template-dialog"><header><div><h2 id="framework-manual-title">手动新建框架</h2></div><button className="icon-button" aria-label="关闭" onClick={onClose}><X size={20} /></button></header><label className="field"><span>框架主题（会作为标题显示）</span><input name="manualFrameworkTopic" autoComplete="off" value={topic} maxLength={120} onChange={(event) => setTopic(event.target.value)} placeholder="例如：职场人必看的5个效率习惯…" /></label><label className="field"><span>起始模板</span><Select value={templateId} onChange={applyTemplate} placeholder="选择模板" options={templates.map((template) => ({ value: template.id, label: template.name, hint: template.isDefault ? '默认' : undefined }))} ariaLabel="起始模板" /></label><div className="framework-template-sections">{sections.map((section, index) => <div key={index}><strong>{index + 1}</strong><input aria-label={`第 ${index + 1} 章名称`} name="sectionName" autoComplete="off" value={section} maxLength={50} onChange={(event) => { const value = event.currentTarget.value; setSections((current) => current.map((item, itemIndex) => itemIndex === index ? value : item)) }} /><button className="icon-button" aria-label={`上移第 ${index + 1} 章`} disabled={index === 0} onClick={() => move(index, -1)}><ChevronUp size={16} /></button><button className="icon-button" aria-label={`下移第 ${index + 1} 章`} disabled={index === sections.length - 1} onClick={() => move(index, 1)}><ChevronDown size={16} /></button><button className="icon-button danger" aria-label={`删除第 ${index + 1} 章`} disabled={sections.length === 1} onClick={() => setSections((current) => current.filter((_, itemIndex) => itemIndex !== index))}><Trash2 size={16} /></button></div>)}</div><button className="button ghost compact" disabled={sections.length >= 20} onClick={() => setSections((current) => [...current, ''])}><Plus size={16} />添加章节</button><footer><span>章节名称必填且不能重复</span><button className="button secondary" onClick={onClose}>取消</button><button className="button primary" disabled={saving || !valid} onClick={() => void save()}>{saving ? <LoaderCircle size={16} className="spin" /> : <PenLine size={16} />}创建空白框架</button></footer></ModalBase>
}

function TemplateDialog({ template, templates, onClose, onSaved, showToast }: { template?: FrameworkTemplate; templates: FrameworkTemplate[]; onClose(): void; onSaved(): Promise<void>; showToast(toast: ToastState): void }): React.JSX.Element {
  const [name, setName] = useState(template?.name ?? '')
  const [sections, setSections] = useState(template?.sections ?? ['标题', '开头', '论点一', '论点二', '论点三', '结尾'])
  const [isDefault, setIsDefault] = useState(template?.isDefault ?? !templates.length)
  const [saving, setSaving] = useState(false)
  async function save(): Promise<void> { setSaving(true); try { await window.moliu.frameworks.saveTemplate({ id: template?.id, name, sections: sections.map((item) => item.trim()).filter(Boolean), isDefault }); await onSaved(); showToast({ type: 'success', message: '框架模板已保存' }) } catch (error) { showToast({ type: 'error', message: errorMessage(error) }) } finally { setSaving(false) } }
  function move(index: number, direction: -1 | 1): void { const target = index + direction; if (target < 0 || target >= sections.length) return; setSections((current) => { const next = [...current]; const [item] = next.splice(index, 1); next.splice(target, 0, item); return next }) }
  return <ModalBase open onClose={onClose} titleId="framework-template-title" bare scrollBody className="framework-template-dialog"><header><div><h2 id="framework-template-title">{template ? '编辑框架模板' : '新建框架模板'}</h2></div><button className="icon-button" aria-label="关闭" onClick={onClose}><X size={20} /></button></header><label className="field"><span>模板名称</span><input name="templateName" autoComplete="off" value={name} maxLength={80} onChange={(event) => setName(event.target.value)} placeholder="例如：故事型深度文章…" /></label>
    {template?.isSystem && (
      <p className="micro-copy framework-system-template-row">
        系统内置模板，章节修改后可随时恢复默认。
        <button className="button ghost compact" onClick={async () => {
          try {
            await window.moliu.frameworks.resetTemplate(template.id)
            await onSaved()
            showToast({ type: 'success', message: '已恢复为系统默认章节' })
          } catch (error) { showToast({ type: 'error', message: errorMessage(error) }) }
        }}>恢复默认章节</button>
      </p>
    )}<div className="framework-template-sections">{sections.map((section, index) => <div key={index}><strong>{index + 1}</strong><input aria-label={`第 ${index + 1} 章名称`} name="sectionName" autoComplete="off" value={section} maxLength={50} onChange={(event) => { const value = event.currentTarget.value; setSections((current) => current.map((item, itemIndex) => itemIndex === index ? value : item)) }} /><button className="icon-button" aria-label={`上移第 ${index + 1} 章`} disabled={index === 0} onClick={() => move(index, -1)}><ChevronUp size={16} /></button><button className="icon-button" aria-label={`下移第 ${index + 1} 章`} disabled={index === sections.length - 1} onClick={() => move(index, 1)}><ChevronDown size={16} /></button><button className="icon-button danger" aria-label={`删除第 ${index + 1} 章`} disabled={sections.length === 1} onClick={() => setSections((current) => current.filter((_, itemIndex) => itemIndex !== index))}><Trash2 size={16} /></button></div>)}</div><button className="button ghost compact" disabled={sections.length >= 20} onClick={() => setSections((current) => [...current, ''])}><Plus size={16} />添加章节</button><footer><label><input type="checkbox" name="isDefault" autoComplete="off" checked={isDefault} onChange={(event) => setIsDefault(event.target.checked)} />设为默认模板</label><span /><button className="button secondary" onClick={onClose}>取消</button><button className="button primary" disabled={saving || !name.trim() || !sections.some((section) => section.trim())} onClick={() => void save()}>{saving ? <LoaderCircle size={16} className="spin" /> : <Save size={16} />}保存模板</button></footer></ModalBase>
}

function FrameworkEditor({ framework, onClose, onSaved, showToast }: { framework: Framework; onClose(): void; onSaved(): Promise<void>; showToast(toast: ToastState): void }): React.JSX.Element {
  const [sections, setSections] = useState<FrameworkSection[]>(framework.sections)
  const [saving, setSaving] = useState(false)
  const [versions, setVersions] = useState<FrameworkVersion[] | null>(null)
  useEffect(() => {
    if (framework.versionCount <= 1) return
    let active = true
    void window.moliu.frameworks.versions(framework.id).then(result => {
      if (active) setVersions(result)
    }).catch(error => {
      if (active) showToast({ type: 'error', message: `读取版本历史失败：${errorMessage(error)}` })
    })
    return () => { active = false }
  }, [framework.id, framework.versionCount, showToast])
  async function save(): Promise<void> { setSaving(true); try { await window.moliu.frameworks.save({ id: framework.id, topicId: framework.topicId, accountId: framework.accountId, materialIds: framework.materialIds, templateId: framework.templateId, manualTopic: framework.manualTopic, status: framework.status, sections, providerId: framework.providerId, model: framework.model }); await onSaved(); showToast({ type: 'success', message: '已保存为框架新版本' }) } catch (error) { showToast({ type: 'error', message: errorMessage(error) }) } finally { setSaving(false) } }
  return <ModalBase open onClose={onClose} titleId="framework-editor-title" bare scrollBody className="framework-editor-dialog"><header><div><h2 id="framework-editor-title">打磨内容框架</h2></div><button className="icon-button" aria-label="关闭" onClick={onClose}><X size={20} /></button></header>
    {framework.versionCount > 1 && (
      <section className="framework-version-history">
        <div className="inline-section-heading">版本历史<span>{framework.versionCount} 个版本</span></div>
        <div className="framework-version-list">
          {!versions ? <p className="micro-copy">正在读取…</p> : versions.map((version) => (
            <div className="framework-version-row" key={version.id}>
              <span><strong>V{version.versionNumber}{version.versionNumber === framework.versionCount ? ' · 当前' : ''}</strong><small>{formatDate(version.createdAt)}{version.model ? ` · ${version.model}` : ''}</small></span>
              {version.versionNumber !== framework.versionCount && <button className="button ghost compact" onClick={() => { setSections(version.sections); showToast({ type: 'info', message: `已载入 V${version.versionNumber}，保存后会成为新版本` }) }}>载入此版本</button>}
            </div>
          ))}
        </div>
      </section>
    )}
    <div className="framework-editor-sections">{sections.map((section, index) => <label className="field" key={section.name}><span>{section.name}</span><textarea name="sectionContent" autoComplete="off" rows={4} value={section.content} onChange={(event) => setSections((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, content: event.target.value } : item))} /></label>)}</div><footer><span>{framework.materialIds.length} 条素材引用</span><button className="button secondary" onClick={onClose}>取消</button><button className="button primary" disabled={saving || sections.some((section) => !section.content.trim())} onClick={() => void save()}>{saving ? <LoaderCircle size={16} className="spin" /> : <Check size={16} />}保存新版本</button></footer></ModalBase>
}


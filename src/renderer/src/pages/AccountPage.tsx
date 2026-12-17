import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  ContactRound,
  ClipboardList,
  Clock3,
  Copy,
  FileText,
  FileUp,
  Globe,
  Lock,
  Pencil,
  Plus,
  RotateCcw,
  Save,
  Search,
  PanelsTopLeft,
  ShieldAlert,
  Sparkles,
  Trash2
} from 'lucide-react'
import {
  DEFAULT_ACCOUNT_FIELD_NAMES,
  WIZARD_QUESTIONS,
  type AccountField,
  type AccountProfile,
  type AccountProfileSummary,
  type AccountRedlineKind,
  type AccountStyleSample,
  type ArticleSummary,
  type GenerateAccountResult,
  type WizardAnswer
} from '../../../shared/contracts'
import { DEFAULT_STYLE_SAMPLE_CHAR_BUDGET, serializeAccountXml } from '../../../shared/domain'
import { ConfirmDialog } from '../components/ConfirmDialog'
import type { RouteId } from '../components/Layout'
import { ImportDialog } from '../components/ImportDialog'
import { PageHeader } from '../components/PageHeader'
import { EmptyState } from '../components/EmptyState'
import { AccountName } from '../components/AccountName'
import { PageBackButton } from '../components/PageBackButton'
import { Select } from '../components/Select'
import { useConfirm } from '../components/useConfirm'
import type { ToastState } from '../components/Toast'
import { errorMessage, formatFullDate } from '../lib'
import { accountDraftKey, clearWizardDraft, emptyWizardDraft, readAccountDraft, readWizardDraft, writeWizardDraft, type WizardDraft } from '../../../shared/account-draft'
import { topicDraftKey } from '../../../shared/topic-composer'
import { AccountLayoutPanel } from '../components/layout/AccountLayoutPanel'
import { AccountTemplatePicker } from '../components/layout/AccountTemplatePicker'

type AccountMode = 'list' | 'wizard'

/**
 * 账号定位的九个默认字段里，真正影响成稿质量的是前三个。
 * 新手面对九个等权空白框容易直接放弃，因此明确标出「最少填哪几个」。
 * 命名与 shared/contracts 中 DEFAULT 字段定义保持一致。
 */


interface AccountPageProps {
  accounts: AccountProfileSummary[]
  onRefresh(): Promise<void>
  onNavigate(route: RouteId): void
  showToast(toast: ToastState): void
}

export function AccountPage({
  accounts,
  onRefresh,
  onNavigate,
  showToast
}: AccountPageProps): React.JSX.Element {
  const [mode, setMode] = useState<AccountMode>('list')
  const [wizardAccountId, setWizardAccountId] = useState<string>()
  const [account, setAccount] = useState<AccountProfile | null>(null)
  const [loadingAccount, setLoadingAccount] = useState(false)
  const [editorDirty, setEditorDirty] = useState(false)
  const accountRequest = useRef(0)
  const { confirm, ConfirmPortal } = useConfirm()

  async function openAccount(id: string): Promise<void> {
    const request = ++accountRequest.current
    setLoadingAccount(true)
    try {
      const result = await window.moliu.accounts.get(id)
      if (request === accountRequest.current) setAccount(result)
    } catch (error) {
      if (request === accountRequest.current) showToast({ type: 'error', message: errorMessage(error) })
    } finally {
      if (request === accountRequest.current) setLoadingAccount(false)
    }
  }

  async function mayLeaveEditor(): Promise<boolean> {
    return !editorDirty || confirm({ title: '有未保存的修改', message: '尚未保存为正式版本。切换后可回到本账号继续编辑，其他页面仍使用已保存的版本。', confirmLabel: '继续切换' })
  }

  useEffect(() => {
    if (mode !== 'list' || !accounts.length || (account && accounts.some(item => item.id === account.id))) return
    const initial = accounts.find(item => item.isCurrent) ?? accounts[0]
    if (initial) void openAccount(initial.id)
  }, [accounts, mode, account?.id])

  async function showSavedAccount(saved: AccountProfile): Promise<void> {
    accountRequest.current += 1
    setAccount(saved)
    setLoadingAccount(false)
    setEditorDirty(false)
    setMode('list')
    await refreshAccounts()
  }

  async function refreshAccounts(): Promise<void> {
    await onRefresh().catch(error => showToast({ type: 'warning', message: '账号已保存，列表刷新失败：' + errorMessage(error) }))
  }

  if (mode === 'wizard') {
    return (
      <AccountWizard
        accounts={accounts}
        wizardAccountId={wizardAccountId}
        onRefresh={onRefresh}
        onBaseline={async saved => {
          accountRequest.current += 1
          setAccount(saved)
          setLoadingAccount(false)
          await refreshAccounts()
        }}
        onCancel={() => setMode('list')}
        onSaved={(saved) => void showSavedAccount(saved)}
        showToast={showToast}
      />
    )
  }

  return (
    <>
    <AccountList
      accounts={accounts}
      selectedId={account?.id}
      onCreate={id => { void (async () => { if (await mayLeaveEditor()) { setWizardAccountId(id); setEditorDirty(false); setMode('wizard') } })() }}
      onOpen={(id) => { void (async () => { if (id !== account?.id && await mayLeaveEditor()) { setEditorDirty(false); await openAccount(id) } })() }}
      onRefresh={onRefresh}
      showToast={showToast}
      detail={account || loadingAccount ? <AccountEditor
        key={account?.id}
        account={account}
        isCurrent={accounts.some(item => item.id === account?.id && item.isCurrent)}
        loading={loadingAccount}
        embedded
        onDirtyChange={setEditorDirty}
        onBack={() => {}}
        onChanged={async (updated) => { setAccount((current) => current?.id === updated.id ? updated : current); await onRefresh() }}
        onNavigate={onNavigate}
        showToast={showToast}
      /> : null}
    />
    {ConfirmPortal}
    </>
  )
}

function AccountList({
  accounts,
  selectedId,
  detail,
  onCreate,
  onOpen,
  onRefresh,
  showToast
}: {
  accounts: AccountProfileSummary[]
  selectedId?: string
  detail: React.ReactNode
  onCreate(accountId?: string): void
  onOpen(id: string): void
  onRefresh(): Promise<void>
  showToast(toast: ToastState): void
}): React.JSX.Element {
  const { confirm, ConfirmPortal } = useConfirm()
  const [deleting, setDeleting] = useState(false)
  const [search, setSearch] = useState('')
  const [importOpen, setImportOpen] = useState(false)
  const filtered = accounts.filter((account) =>
    account.name.toLowerCase().includes(search.trim().toLowerCase())
  )

  async function removeAccount(account: AccountProfileSummary): Promise<void> {
    if (!(await confirm({
      title: '删除这个账号？',
      message: `“${account.name}”及其全部版本将被永久删除，且无法恢复。`,
      danger: true,
      confirmLabel: '永久删除账号'
    }))) return

    setDeleting(true)
    try {
      await window.moliu.accounts.remove(account.id)
      localStorage.removeItem(accountDraftKey(account.id))
      localStorage.removeItem(topicDraftKey(account.id))
      clearWizardDraft(localStorage, account.id)
      await onRefresh()
      showToast({ type: 'success', message: '账号已删除' })
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    } finally {
      setDeleting(false)
    }
  }

  return (
    <div className="page account-list-page">
      <PageHeader
        title="账号定位"
        actions={<div className="page-intro-actions">
          <button className="button secondary" onClick={() => setImportOpen(true)}><FileUp size={16} />导入账号定位</button>
          {accounts.length > 0 && <button className="button secondary" onClick={() => onCreate()}><Plus size={16} />新建账号</button>}
        </div>}
      />

      {accounts.length ? (
        <>
          <section className="account-workspace page-workspace">
          <div className="account-directory">
          <div className="list-toolbar">
            <label className="search-field">
              <Search size={16} />
              <input
                type="search"
                inputMode="search"
                name="searchKeyword"
                autoComplete="off"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="搜索账号名称…"
              />
            </label>
          </div>
          <div className="account-directory-count"><span>全部账号</span><span>{filtered.length} 个</span></div>
          <div className="account-card-grid">
            <div className="account-cards">
              {filtered.map(account => (
                <article
                  key={account.id}
                  className={`account-card ${account.id === selectedId ? 'selected' : ''}`}
                  aria-current={account.id === selectedId ? true : undefined}
                >
                  <button type="button" className="account-card-select" onClick={() => onOpen(account.id)} aria-label={`查看 ${account.name}`}>
                  <div className="account-card-head">
                    <h3><AccountName name={account.name} /></h3>
                    {account.isCurrent && <span className="account-current-label">当前使用</span>}
                  </div>
                  <time dateTime={account.updatedAt}>{formatFullDate(account.updatedAt)}</time>
                  </button>
                  {account.status === 'draft' && readWizardDraft(localStorage, [account], account.id).baseline &&
                    <button className="text-button" onClick={() => onCreate(account.id)}>继续向导</button>}
                  <footer>
                    <div className="account-card-actions">
                      <button type="button" className="icon-button danger" aria-label={`删除 ${account.name}`} title="删除账号" disabled={deleting} onClick={() => void removeAccount(account)}>
                        <Trash2 size={16} />
                      </button>
                    </div>
                  </footer>
                </article>
              ))}
            </div>
          </div>
          {!filtered.length && (
            <div className="account-search-empty" role="status"><Search size={20} aria-hidden /><strong>没有匹配的账号</strong></div>
          )}
          </div>
          <div className="account-detail">{detail}</div>
          </section>
        </>
      ) : (
        <section className="account-start page-workspace">
          <EmptyState icon={ContactRound} title="还没有账号定位" description="新建或导入账号定位，记录目标读者和写作风格。也可以先写一篇通用草稿。" actionLabel="新建账号" onAction={() => onCreate()} />
        </section>
      )}
      <ImportDialog
        open={importOpen}
        kind="account"
        onClose={() => setImportOpen(false)}
        onImported={() => { void onRefresh() }}
        showToast={showToast}
      />
      {ConfirmPortal}
    </div>
  )
}

const wizardStepLabels: Record<(typeof WIZARD_QUESTIONS)[number]['id'], string> = {
  name: '账号名称',
  domain: '内容领域',
  audience: '目标读者',
  style: '写作风格',
  persona: 'IP 人设',
  difference: '差异化',
  value: '读者收益'
}

function AccountWizard({
  accounts,
  wizardAccountId,
  onRefresh,
  onBaseline,
  onCancel,
  onSaved,
  showToast
}: {
  accounts: AccountProfileSummary[]
  wizardAccountId?: string
  onRefresh(): Promise<void>
  onBaseline(account: AccountProfile): Promise<void>
  onCancel(): void
  onSaved(account: AccountProfile): void
  showToast(toast: ToastState): void
}): React.JSX.Element {
  const [initial] = useState(() => readWizardDraft(localStorage, accounts, wizardAccountId))
  const [answers, setAnswers] = useState(initial.answers)
  const [step, setStep] = useState(initial.baseline ? WIZARD_QUESTIONS.length : 0)
  const [extraContext, setExtraContext] = useState(initial.extraContext)
  const [generating, setGenerating] = useState(false)
  const [generated, setGenerated] = useState<GenerateAccountResult>()
  const [fields, setFields] = useState<AccountField[]>([])
  const [saving, setSaving] = useState(false)
  const [confirmRegenerate, setConfirmRegenerate] = useState(false)
  /** 基线先行：进入生成前先把答案落成草稿账号，AI 失败/中断也不丢答案 */
  const [baseline, setBaseline] = useState(initial.baseline)
  const finished = useRef(false)
  const mounted = useRef(true)
  const inFlight = useRef(false)
  const [storageError, setStorageError] = useState(false)
  const [initialLayoutThemeId, setInitialLayoutThemeId] = useState('')
  const [initialLayoutThemes, setInitialLayoutThemes] = useState<Array<{ value: string; label: string }>>([])
  useEffect(() => {
    mounted.current = true
    void window.moliu.layouts.themes().then(items => {
      if (mounted.current) setInitialLayoutThemes(items.map(item => ({ value: item.id, label: item.name })))
    }).catch(() => undefined)
    return () => { mounted.current = false }
  }, [])

  function persistDraft(draft: WizardDraft): boolean {
    if (finished.current || !mounted.current) return false
    try {
      writeWizardDraft(localStorage, draft)
      setStorageError(false)
      return true
    } catch {
      setStorageError(true)
      return false
    }
  }
  useEffect(() => {
    persistDraft({ answers, extraContext, baseline })
  }, [answers, extraContext, baseline])

  const currentQuestion = WIZARD_QUESTIONS[step]
  const answered = answers.filter((item) => item.answer.trim())

  function updateAnswer(value: string): void {
    setAnswers((current) =>
      current.map((item, index) => index === step ? { ...item, answer: value } : item)
    )
  }

  async function ensureBaseline(): Promise<WizardDraft['baseline']> {
    if (baseline && !baseline.pending) return baseline
    if (!baseline && !answered.length && !fields.length) return undefined
    // 预写两把稳定 ID，再发首次 IPC。即使 SQLite 成功后回包丢失，重开仍重放同一版本。
    const pending = baseline ?? { id: crypto.randomUUID(), currentVersionId: crypto.randomUUID(), versionCount: 1, pending: true }
    if (!persistDraft({ answers, extraContext, baseline: pending })) {
      throw new Error('暂存失败，未创建账号。请检查本地存储空间后重试')
    }
    setBaseline(pending)
    try {
      const saved = await window.moliu.accounts.save({
        id: pending.id,
        createDraftVersionId: pending.currentVersionId,
        fields: answered.length ? baselineFieldsFromAnswers(answers) : fields,
        wizardAnswers: answers,
        status: 'draft',
        source: 'manual'
      })
      const reference = { id: saved.id, currentVersionId: saved.currentVersionId, versionCount: saved.versionCount }
      // 全局导航不会等待 IPC。已切走时保留预写的独立副本，不覆盖后来打开的另一份向导。
      if (!mounted.current) {
        await onRefresh().catch(() => undefined)
        return reference
      }
      persistDraft({ answers, extraContext, baseline: reference })
      setBaseline(reference)
      await onBaseline(saved)
      if (mounted.current) showToast({ type: 'info', message: '已先把答案保存为草稿基线，生成失败也不会丢失' })
      return reference
    } catch (error) {
      // 不用 undefined ID 补写另一份：重试或重新打开时仍持有 pending。
      await onRefresh().catch(() => undefined)
      throw new Error('草稿基线尚未确认，请重试：' + errorMessage(error))
    }
  }

  async function generate(): Promise<void> {
    if (inFlight.current) return
    inFlight.current = true
    setGenerating(true)
    try {
      await ensureBaseline()
      if (!mounted.current) return
      const result = await window.moliu.accounts.generate({
        answers,
        extraContext
      })
      if (!mounted.current) return
      setGenerated(result)
      setFields(result.fields)
      showToast({ type: 'success', message: `账号定位已生成 · ${result.latencyMs}ms` })
    } catch (error) {
      if (mounted.current) showToast({ type: 'error', message: errorMessage(error) })
    } finally {
      inFlight.current = false
      setGenerating(false)
      setConfirmRegenerate(false)
    }
  }

  async function save(status: 'draft' | 'locked'): Promise<void> {
    if (inFlight.current) return
    inFlight.current = true
    setSaving(true)
    try {
      // 同一次点击先存基线再锁定，不能读尚未刷新的 React 状态。
      const base = await ensureBaseline()
      const saved = await window.moliu.accounts.save({
        id: base?.id,
        expectedDraftVersionId: base?.currentVersionId,
        initialLayoutThemeId: initialLayoutThemeId || undefined,
        fields,
        wizardAnswers: answers,
        status,
        source: generated ? 'ai' : 'manual',
        providerId: generated?.providerId,
        model: generated?.model
      })
      finished.current = true
      if (!mounted.current) {
        await onRefresh().catch(() => undefined)
        return
      }
      try { clearWizardDraft(localStorage, saved.id) } catch { /* 已保存的版本不会被旧基线覆盖 */ }
      showToast({ type: 'success', message: status === 'locked' ? '账号已保存并锁定' : '草稿已保存' })
      onSaved(saved)
    } catch (error) {
      if (mounted.current) showToast({ type: 'error', message: errorMessage(error) })
    } finally {
      inFlight.current = false
      setSaving(false)
    }
  }

  function startManual(): void {
    // 带上向导里已回答的 7 问（与草稿基线同一套映射），别让用户在手动表单里重打一遍
    setFields(baselineFieldsFromAnswers(answers).map((field) => (
      field.name === '账号名称' && !answers[0]?.answer.trim() ? { ...field, value: '' } : field
    )))
  }

  return (
    <div className="page wizard-page">
      <PageHeader
        title="账号定位"
        leading={<PageBackButton label="返回账号列表" disabled={saving || (generating && baseline?.pending)} onClick={onCancel} />}
        actions={step < 7 || fields.length > 0 ? <>
          {step < 7 ? <>
            <button className="button secondary" disabled={step === 0} onClick={() => setStep((current) => Math.max(0, current - 1))}>
              <ArrowLeft size={16} />上一问
            </button>
            <button className="button primary" onClick={() => setStep((current) => Math.min(7, current + 1))}>
              {answers[step].answer.trim() ? '保存并继续' : '跳过这一问'}<ArrowRight size={16} />
            </button>
          </> : fields.length > 0 ? <>
            <button className="button secondary" onClick={() => setConfirmRegenerate(true)} disabled={generating || saving}>
              <RotateCcw size={16} />重新生成
            </button>
            <button className="button secondary" disabled={saving || generating} onClick={() => void save('draft')}>
              <Save size={16} />{saving ? '保存中…' : '保存为草稿'}
            </button>
            <button className="button primary" disabled={saving || generating} onClick={() => void save('locked')}>
              <Lock size={16} />{saving ? '保存中…' : '保存并锁定'}
            </button>
          </> : null}
        </> : undefined}
      />

      <section className="wizard-shell page-workspace page-workspace-scroll">
        <aside className="wizard-steps" aria-label="账号定位步骤">
          
          <ol>
            {WIZARD_QUESTIONS.map((question, index) => (
              <li
                key={question.id}
                className={`${step === index ? 'active' : ''} ${answers[index].answer.trim() ? 'done' : ''}`}
              >
                <span>{answers[index].answer.trim() ? <Check size={16} /> : index + 1}</span>
                <button aria-current={step === index ? 'step' : undefined} title={question.question} onClick={() => setStep(index)}>{wizardStepLabels[question.id]}</button>
              </li>
            ))}
            <li className={step === 7 ? 'active' : ''}>
              <span><ClipboardList size={15} aria-hidden="true" /></span><button aria-current={step === 7 ? 'step' : undefined} onClick={() => setStep(7)}>生成结果</button>
            </li>
          </ol>
        </aside>

        <div className="wizard-workspace">
          {storageError && <p className="inline-alert" role="alert">本地暂存失败，请检查存储空间并重试后再离开。</p>}
          {baseline && !fields.length && !generating && <p className="micro-copy">
            正在继续草稿「{accounts.find(item => item.id === baseline.id)?.name || '未命名账号'}」，保存时会更新同一账号。
            <button className="text-button" disabled={saving} onClick={() => {
              setBaseline(undefined)
              setAnswers(emptyWizardDraft().answers)
              setExtraContext('')
              setStep(0)
            }}>另建账号</button>
          </p>}
          {step === 7 && fields.length > 0 && <label className="field">
            <span>默认公众号模板</span>
            <Select ariaLabel="默认公众号模板" value={initialLayoutThemeId} onChange={setInitialLayoutThemeId}
              disabled={saving} options={[{ value: '', label: '暂不关联' }, ...initialLayoutThemes]} />
          </label>}
          {step < 7 && currentQuestion ? (
            <div className="question-card">
              <h3 id="wizard-current-question">
                <span className="question-number" aria-hidden="true">{String(step + 1).padStart(2, '0')}</span>
                {currentQuestion.question}
              </h3>
              {currentQuestion.hint && <p className="question-hint">{currentQuestion.hint}</p>}
              <label className="textarea-field">
                <textarea
                  name="wizardAnswer"
                  aria-labelledby="wizard-current-question"
                  autoComplete="off"
                  autoFocus
                  value={answers[step].answer}
                  onChange={(event) => updateAnswer(event.target.value)}
                  placeholder="在这里写下你的想法…"
                  maxLength={800}
                />
                <span>{answers[step].answer.length} / 800</span>
              </label>
            </div>
          ) : fields.length ? (
            <>
            {generated && <div className="generation-meta">
              <span><Sparkles size={16} />{generated.model}</span>
              <span><Clock3 size={16} />{generated.latencyMs}ms</span>
            </div>}
            <GeneratedFields
              fields={fields}
              locked={false}
              onChange={setFields}
              onAdd={() => setFields((current) => [...current, newCustomField()])}
              onRemove={(id) => setFields((current) => current.filter((field) => field.id !== id))}
            />
            </>
          ) : (
            <div className="generation-ready">
              <h3>确认定位信息</h3>
              {answered.length > 0 && <dl className="wizard-answer-review">
                {answered.map(item => (
                  <div key={item.questionId}>
                    <dt>{item.question}</dt>
                    <dd>{item.answer}</dd>
                  </div>
                ))}
              </dl>}
              <label className="field">
                <span>补充说明（可选）</span>
                <textarea
                  name="extraContext"
                  autoComplete="off"
                  value={extraContext}
                  onChange={(event) => setExtraContext(event.target.value)}
                  placeholder="补充边界、偏好或背景"
                />
              </label>
              <div className="wizard-generation-actions">
                <button className="button secondary" onClick={startManual} disabled={generating}>手动填写字段</button>
                <button className="button primary" disabled={generating} onClick={() => void generate()}>
                  {generating && <span className="spinner" />}
                  {generating ? '正在生成定位' : '生成账号定位'}
                </button>
              </div>
            </div>
          )}
        </div>

      </section>

      <ConfirmDialog
        open={confirmRegenerate}
        title="重新生成账号定位？"
        message="当前生成结果尚未保存。重新生成会替换页面上的字段内容。"
        confirmLabel="确认重新生成"
        onCancel={() => setConfirmRegenerate(false)}
        onConfirm={() => void generate()}
      />
    </div>
  )
}

type AccountDimension = 'fields' | 'redlines' | 'samples' | 'platforms' | 'memories' | 'layout'

const dimensionTabs: Array<{ id: AccountDimension; label: string }> = [
  { id: 'fields', label: '定位字段' },
  { id: 'redlines', label: '内容红线' },
  { id: 'samples', label: '标杆样文' },
  { id: 'platforms', label: '平台账号' },
  { id: 'layout', label: '公众号版式' },
  { id: 'memories', label: '账号记忆' }
]

function AccountEditor({
  account,
  isCurrent,
  loading,
  onBack,
  onChanged,
  onNavigate,
  showToast,
  embedded = false,
  onDirtyChange
}: {
  account: AccountProfile | null
  isCurrent: boolean
  loading: boolean
  onBack(): void
  onChanged(account: AccountProfile): Promise<void>
  onNavigate(route: RouteId): void
  showToast(toast: ToastState): void
  embedded?: boolean
  onDirtyChange?(dirty: boolean): void
}): React.JSX.Element {
  const { confirm, ConfirmPortal } = useConfirm()
  const [fields, setFields] = useState<AccountField[]>([])
  const [dirty, setDirty] = useState(false)
  const [editingLocked, setEditingLocked] = useState(false)
  const [storageFailed, setStorageFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [dimension, setDimension] = useState<AccountDimension>('fields')
  const [viewVersionId, setViewVersionId] = useState<string>()
  const [layoutDirty, setLayoutDirty] = useState(false)
  const leaveLayoutMessage = import.meta.env.RENDERER_VITE_LAYOUT_STUDIO === 'internal'
    ? '当前参数尚未保存为草稿。本窗口会暂存编辑；保存草稿后可跨重启继续。'
    : '尚未保存所选的默认模板，离开后仍使用原模板。'

  const editorAccountId = useRef<string | undefined>(undefined)
  useEffect(() => {
    const accountChanged = editorAccountId.current !== account?.id
    editorAccountId.current = account?.id
    // 同账号的红线、样文、平台等刷新不能覆盖尚未保存的定位草稿。
    if (!accountChanged && dirty) return
    setViewVersionId(undefined)
    const draft = account ? readAccountDraft(localStorage, account) : undefined
    setFields(draft ?? account?.fields ?? [])
    setDirty(Boolean(draft))
    setEditingLocked(Boolean(draft))
    setStorageFailed(false)
  }, [account])

  useEffect(() => { onDirtyChange?.(dirty || layoutDirty) }, [dirty, layoutDirty, onDirtyChange])

  if (loading || !account) {
    return <div className="page loading-page"><span className="spinner" /><p>正在读取账号…</p></div>
  }

  const loadedAccount = account
  const locked = loadedAccount.status === 'locked' && !editingLocked
  const viewedVersion = loadedAccount.versions.find(version => version.id === viewVersionId && version.id !== loadedAccount.currentVersionId)
  const visibleFields = viewedVersion?.fields ?? fields

  function updateFields(next: AccountField[]): void {
    setFields(next)
    setDirty(true)
    try {
      localStorage.setItem(accountDraftKey(loadedAccount.id), JSON.stringify({
        baseVersionId: loadedAccount.currentVersionId, fields: next
      }))
      setStorageFailed(false)
    } catch {
      setStorageFailed(true)
    }
  }

  async function discardChanges(): Promise<void> {
    if (dirty && !(await confirm({ title: '放弃定位修改？', message: '本地暂存的修改会被清除，恢复到已保存的版本。', confirmLabel: '放弃修改', danger: true }))) return
    localStorage.removeItem(accountDraftKey(loadedAccount.id))
    setFields(loadedAccount.fields)
    setDirty(false)
    setEditingLocked(false)
    setStorageFailed(false)
  }

  /** 六维扩展数据变更后重拉账号（红线/平台/记忆不入版本库，直接生效） */
  async function reloadDimension(): Promise<void> {
    const updated = await window.moliu.accounts.get(loadedAccount.id)
    if (updated) await onChanged(updated)
  }

  async function save(status: 'draft' | 'locked' = loadedAccount.status): Promise<void> {
    setSaving(true)
    try {
      const updated = await window.moliu.accounts.save({
        id: loadedAccount.id,
        fields,
        wizardAnswers: loadedAccount.wizardAnswers,
        status,
        source: 'manual'
      })
      localStorage.removeItem(accountDraftKey(loadedAccount.id))
      setDirty(false)
      setEditingLocked(false)
      setStorageFailed(false)
      await onChanged(updated)
      showToast({ type: 'success', message: status === 'locked' ? '新版本已保存并锁定' : '新版本已保存' })
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    } finally {
      setSaving(false)
    }
  }

  async function setCurrent(openHotspots = false): Promise<void> {
    setSaving(true)
    try {
      if (!isCurrent) {
        await window.moliu.accounts.setCurrent(loadedAccount.id)
        const updated = await window.moliu.accounts.get(loadedAccount.id)
        if (!updated) throw new Error('账号不存在，未切换账号')
        await onChanged(updated)
        showToast({ type: 'success', message: `已设为当前账号：${loadedAccount.name}` })
      }
      if (openHotspots) onNavigate('hotspots')
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="page account-editor-page">
      <div className="editor-heading page-intro">
        {!embedded && <div className="editor-back"><PageBackButton label="返回账号列表" onClick={async () => {
          if (layoutDirty && !(await confirm({ title: '离开版式编辑？', message: leaveLayoutMessage, confirmLabel: '返回账号列表' }))) return
          onBack()
        }} /></div>}
        <div className="editor-title">
          {embedded && <span className="account-profile-label">正在编辑</span>}
          <h1>{loadedAccount.name}</h1>
          {dirty && <span className="unsaved-dot">{storageFailed ? '暂存失败，请先保存再离开' : '本地暂存 · 未保存版本'}</span>}
        </div>
        <div className="editor-heading-actions">
          {!isCurrent && (
            <button className="button secondary" disabled={saving} onClick={() => void setCurrent()}>设为当前</button>
          )}
          {viewedVersion ? null : locked ? (
            <button className="button secondary" disabled={saving} onClick={() => setEditingLocked(true)}>
              编辑
            </button>
          ) : (
            <>
              {(editingLocked || dirty) && <button className="button ghost compact" disabled={saving} onClick={() => void discardChanges()}>{dirty ? '放弃修改' : '取消编辑'}</button>}
              <button className="button secondary" disabled={!dirty || saving} onClick={() => void save('draft')}>
                <Save size={16} />保存版本
              </button>
              <button className="button primary" disabled={saving} onClick={() => void save('locked')}>
                <Lock size={16} />保存并锁定
              </button>
            </>
          )}
          {locked && (
            <button className="button primary" disabled={saving} onClick={() => void setCurrent(true)}>
              找热点
            </button>
          )}
        </div>
      </div>

      <div className="workspace-tabs account-dimension-tabs" role="tablist" aria-label="账号维度">
        {dimensionTabs.map((tab) => (
          <button
            key={tab.id}
            role="tab"
            aria-selected={dimension === tab.id}
            className={dimension === tab.id ? 'active' : ''}
            onClick={async () => {
              if (tab.id === dimension) return
              if (layoutDirty && !(await confirm({ title: '离开版式编辑？', message: leaveLayoutMessage, confirmLabel: '切换页签' }))) return
              setDimension(tab.id)
            }}
          >
            {tab.id === 'fields' && <ContactRound size={16} />}
            {tab.id === 'redlines' && <ShieldAlert size={16} />}
            {tab.id === 'samples' && <FileText size={16} />}
            {tab.id === 'platforms' && <Globe size={16} />}
            {tab.id === 'memories' && <BookOpen size={16} />}
            {tab.id === 'layout' && <PanelsTopLeft size={16} />}
            {tab.label}
            {tab.id === 'redlines' && loadedAccount.redlines.length > 0 && <span className="count-badge">{loadedAccount.redlines.length}</span>}
            {tab.id === 'samples' && loadedAccount.styleSamples.length > 0 && <span className="count-badge">{loadedAccount.styleSamples.length}</span>}
            {tab.id === 'platforms' && loadedAccount.platformAccounts.length > 0 && <span className="count-badge">{loadedAccount.platformAccounts.length}</span>}
            {tab.id === 'memories' && loadedAccount.memories.length > 0 && <span className="count-badge">{loadedAccount.memories.length}</span>}
          </button>
        ))}
      </div>

      {dimension === 'fields' && (
        <section className="account-editor-grid page-workspace">
          <div className="panel fields-panel">
            <div className="section-heading">
              <div><h3>定位字段</h3></div>
            </div>
            <GeneratedFields
              fields={visibleFields}
              locked={locked || saving || Boolean(viewedVersion)}
              onChange={updateFields}
              onAdd={() => updateFields([...fields, newCustomField()])}
              onRemove={(id) => {
                const field = fields.find((item) => item.id === id)
                // 已填了内容的字段删除不可恢复，先确认；空字段直接删
                if (field && !field.value.trim()) { updateFields(fields.filter((item) => item.id !== id)); return }
                void confirm({ title: '删除字段', message: `「${field?.name || '未命名字段'}」的内容会一并删除。`, danger: true, confirmLabel: '删除' }).then((ok) => { if (ok) updateFields(fields.filter((item) => item.id !== id)) })
              }}
            />
          </div>

          <aside className="account-context account-context-details">
            <section className="panel xml-panel">
              <div className="section-heading">
                <div><h3>结构预览</h3></div>
                <button
                  className="icon-button"
                  title="复制"
                  aria-label="复制"
                  onClick={() => {
                    void navigator.clipboard.writeText(serializeAccountXml(visibleFields, loadedAccount.redlines, {
                      memories: loadedAccount.memories,
                      samples: loadedAccount.styleSamples
                    }))
                    showToast({ type: 'success', message: '结构内容已复制' })
                  }}
                >
                  <Copy size={16} />
                </button>
              </div>
              <div className="xml-panel-details">
                <pre>{serializeAccountXml(visibleFields, loadedAccount.redlines, {
                  memories: loadedAccount.memories,
                  samples: loadedAccount.styleSamples
                })}</pre>
              </div>
            </section>

            <section className="panel version-panel">
              <div className="section-heading">
                <div><h3>版本历史</h3></div>
              </div>
              <div className="version-list">
                {loadedAccount.versions.map((version) => (
                  <button
                    key={version.id}
                    type="button"
                    className="account-version-row"
                    aria-pressed={version.id === (viewedVersion?.id ?? loadedAccount.currentVersionId)}
                    onClick={() => setViewVersionId(version.id)}
                  >
                    <strong>{version.versionNumber}.0</strong>
                    <time dateTime={version.createdAt}>{formatFullDate(version.createdAt)}</time>
                  </button>
                ))}
              </div>
            </section>

          </aside>
        </section>
      )}

      {dimension === 'redlines' && (
        <AccountRedlinesPanel account={loadedAccount} onChanged={() => void reloadDimension()} showToast={showToast} />
      )}
      {dimension === 'samples' && (
        <AccountStyleSamplesPanel account={loadedAccount} onChanged={() => void reloadDimension()} showToast={showToast} />
      )}
      {dimension === 'platforms' && (
        <AccountPlatformsPanel account={loadedAccount} onChanged={() => void reloadDimension()} showToast={showToast} />
      )}
      {dimension === 'memories' && (
        <AccountMemoriesPanel account={loadedAccount} onChanged={() => void reloadDimension()} showToast={showToast} />
      )}
      {dimension === 'layout' && (import.meta.env.RENDERER_VITE_LAYOUT_STUDIO === 'internal' ?
        <AccountLayoutPanel key={loadedAccount.id} accountId={loadedAccount.id} accountName={loadedAccount.name} showToast={showToast} onDirtyChange={setLayoutDirty} />
        : <AccountTemplatePicker key={loadedAccount.id} accountId={loadedAccount.id} showToast={showToast} onDirtyChange={setLayoutDirty} />
      )}

      {ConfirmPortal}
    </div>
  )
}

/** 红线面板：要做的 / 禁止的 / 合规底线，全阶段注入生成 prompt */
function AccountRedlinesPanel({ account, onChanged, showToast }: {
  account: AccountProfile
  onChanged(): void
  showToast(toast: ToastState): void
}): React.JSX.Element {
  const { confirm, ConfirmPortal } = useConfirm()
  const [kind, setKind] = useState<AccountRedlineKind>('dont')
  const [content, setContent] = useState('')
  const [busy, setBusy] = useState(false)

  const kindOptions: Array<{ value: AccountRedlineKind; label: string }> = [
    { value: 'do', label: '必须做到' },
    { value: 'dont', label: '禁止' },
    { value: 'compliance', label: '合规底线' }
  ]
  const kindLabel = (value: AccountRedlineKind): string => kindOptions.find((option) => option.value === value)?.label ?? value

  async function add(): Promise<void> {
    if (!content.trim()) return
    setBusy(true)
    try {
      await window.moliu.accounts.addRedline({ profileId: account.id, kind, content })
      setContent('')
      onChanged()
      showToast({ type: 'success', message: '红线已添加，之后每次生成都会强制注入' })
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    } finally {
      setBusy(false)
    }
  }

  async function remove(id: string): Promise<void> {
    // 红线是用户手工积累的生成规则，删除不可恢复，先确认
    if (!(await confirm({ title: '删除红线', message: '删除后，之后的生成将不再注入这条规则。', danger: true, confirmLabel: '删除' }))) return
    try {
      await window.moliu.accounts.removeRedline(id)
      onChanged()
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    }
  }

  return (
    <section className="panel dimension-panel">
      <div className="section-heading">
        <div>
          <h3>偏好与红线</h3>
        </div>
      </div>
      <div className="dimension-add-row">
        <label className="field">
          <span>类型</span>
          <Select value={kind} onChange={(value) => setKind(value as AccountRedlineKind)} ariaLabel="红线类型" options={kindOptions} />
        </label>
        <label className="field dimension-add-main">
          <span>内容</span>
          <input
            name="redlineContent"
            autoComplete="off"
            value={content}
            maxLength={500}
            onChange={(event) => setContent(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter' && content.trim()) void add() }}
            placeholder="例：不蹭灾难类热点；每篇必须有真实数据来源"
          />
        </label>
        <button className="button primary" disabled={busy || !content.trim()} onClick={() => void add()}>
          <Plus size={16} />添加
        </button>
      </div>
      <div className="dimension-list">
        {account.redlines.map((redline) => (
          <div key={redline.id} className="dimension-item">
            <span className={`badge ${redline.kind === 'dont' ? 'danger' : redline.kind === 'compliance' ? 'warning' : 'success'}`}>
              {kindLabel(redline.kind)}
            </span>
            <span className="dimension-item-main">{redline.content}</span>
            <button className="icon-button danger" title="删除" aria-label="删除红线" onClick={() => void remove(redline.id)}>
              <Trash2 size={16} />
            </button>
          </div>
        ))}
        {!account.redlines.length && <p className="micro-copy">还没有红线</p>}
      </div>
      {ConfirmPortal}
    </section>
  )
}

/** 平台面板：这个账号在各平台的身份绑定 */
function AccountPlatformsPanel({ account, onChanged, showToast }: {
  account: AccountProfile
  onChanged(): void
  showToast(toast: ToastState): void
}): React.JSX.Element {
  const { confirm, ConfirmPortal } = useConfirm()
  const [platform, setPlatform] = useState('微信公众号')
  const [handle, setHandle] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)

  const platformPresets = ['微信公众号', '小红书', '抖音', 'B站', '知乎', '视频号', '微博', '快手']

  async function add(): Promise<void> {
    if (!handle.trim()) return
    setBusy(true)
    try {
      await window.moliu.accounts.addPlatformAccount({ profileId: account.id, platform, handle, note: note.trim() || undefined })
      setHandle('')
      setNote('')
      onChanged()
      showToast({ type: 'success', message: '平台身份已绑定' })
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    } finally {
      setBusy(false)
    }
  }

  async function remove(id: string): Promise<void> {
    if (!(await confirm({ title: '解绑平台账号', message: '解绑后，发布与数据回溯将不再关联这个平台身份。', danger: true, confirmLabel: '解绑' }))) return
    try {
      await window.moliu.accounts.removePlatformAccount(id)
      onChanged()
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    }
  }

  return (
    <section className="panel dimension-panel">
      <div className="section-heading">
        <div>
          <h3>平台身份</h3>
        </div>
      </div>
      <div className="dimension-add-row">
        <label className="field">
          <span>平台</span>
          <Select value={platform} onChange={setPlatform} ariaLabel="平台" options={platformPresets.map((name) => ({ value: name, label: name }))} />
        </label>
        <label className="field">
          <span>账号名 / ID</span>
          <input
            name="platformHandle"
            autoComplete="off"
            value={handle}
            maxLength={100}
            onChange={(event) => setHandle(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter' && handle.trim()) void add() }}
            placeholder="例：心流实验室"
          />
        </label>
        <label className="field dimension-add-main">
          <span>备注（可选）</span>
          <input
            name="platformNote"
            autoComplete="off"
            value={note}
            maxLength={200}
            onChange={(event) => setNote(event.target.value)}
            placeholder="例：主号；周更三篇"
          />
        </label>
        <button className="button primary" disabled={busy || !handle.trim()} onClick={() => void add()}>
          <Plus size={16} />绑定
        </button>
      </div>
      <div className="dimension-list">
        {account.platformAccounts.map((binding) => (
          <div key={binding.id} className="dimension-item">
            <span className="badge primary">{binding.platform}</span>
            <span className="dimension-item-main">
              <strong>{binding.handle}</strong>
              {binding.note && <small>{binding.note}</small>}
            </span>
            <button className="icon-button danger" title="解绑" aria-label="解绑平台账号" onClick={() => void remove(binding.id)}>
              <Trash2 size={16} />
            </button>
          </div>
        ))}
        {!account.platformAccounts.length && <p className="micro-copy">还没有绑定任何平台身份。</p>}
      </div>
      {ConfirmPortal}
    </section>
  )
}

/** 记忆面板：账号长期记忆，append-only + 内容去重 */
function AccountMemoriesPanel({ account, onChanged, showToast }: {
  account: AccountProfile
  onChanged(): void
  showToast(toast: ToastState): void
}): React.JSX.Element {
  const { confirm, ConfirmPortal } = useConfirm()
  const [insight, setInsight] = useState('')
  const [action, setAction] = useState('')
  const [source, setSource] = useState('用户自述')
  const [busy, setBusy] = useState(false)

  const sourcePresets = ['用户自述', '发布复盘', '数据反馈', '受众互动']

  async function add(): Promise<void> {
    if (!insight.trim()) return
    setBusy(true)
    try {
      const result = await window.moliu.accounts.addMemory({
        profileId: account.id,
        insight,
        action: action.trim() || undefined,
        source
      })
      setInsight('')
      setAction('')
      onChanged()
      showToast(
        result.created
          ? { type: 'success', message: '记忆已沉淀到账号画像' }
          : { type: 'info', message: '相同内容的记忆已存在，未重复添加' }
      )
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    } finally {
      setBusy(false)
    }
  }

  async function remove(id: string): Promise<void> {
    if (!(await confirm({ title: '删除账号记忆', message: '这条经验会从账号的长期记忆中移除，之后的生成不再引用。', danger: true, confirmLabel: '删除' }))) return
    try {
      await window.moliu.accounts.removeMemory(id)
      onChanged()
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    }
  }

  return (
    <section className="panel dimension-panel">
      <div className="section-heading">
        <div>
          <h3>长期记忆</h3>
          <p className="micro-copy">只记录可复用的经验，重复内容会自动去重。</p>
        </div>
      </div>
      <div className="dimension-add-column">
        <div className="dimension-add-row">
          <label className="field">
            <span>来源</span>
            <Select value={source} onChange={setSource} ariaLabel="记忆来源" options={sourcePresets.map((name) => ({ value: name, label: name }))} />
          </label>
          <label className="field dimension-add-main">
            <span>经验洞察</span>
            <input
              name="memoryInsight"
              autoComplete="off"
              value={insight}
              maxLength={500}
              onChange={(event) => setInsight(event.target.value)}
              placeholder="例：带真实踩坑经历的选题打开率明显更高"
            />
          </label>
        </div>
        <div className="dimension-add-row">
          <label className="field dimension-add-main">
            <span>行动建议（可选）</span>
            <input
              name="memoryAction"
              autoComplete="off"
              value={action}
              maxLength={500}
              onChange={(event) => setAction(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Enter' && insight.trim()) void add() }}
              placeholder="例：每月至少一篇“失败复盘”型选题"
            />
          </label>
          <button className="button primary" disabled={busy || !insight.trim()} onClick={() => void add()}>
            <Plus size={16} />记录
          </button>
        </div>
      </div>
      <div className="dimension-list">
        {account.memories.map((memory) => (
          <div key={memory.id} className="dimension-item">
            <span className="badge neutral">{memory.source}</span>
            <span className="dimension-item-main">
              <strong>{memory.insight}</strong>
              {memory.action && <small>→ {memory.action}</small>}
              <small className="dimension-item-date">{memory.memoryDate}</small>
            </span>
            <button className="icon-button danger" title="删除" aria-label="删除记忆" onClick={() => void remove(memory.id)}>
              <Trash2 size={16} />
            </button>
          </div>
        ))}
        {!account.memories.length && <p className="micro-copy">发布复盘的经验会记到这里</p>}
      </div>
      {ConfirmPortal}
    </section>
  )
}

/** 标杆样文面板：Few-Shot 语感参考，仅学表达风格不复用事实 */
function AccountStyleSamplesPanel({ account, onChanged, showToast }: {
  account: AccountProfile
  onChanged(): void
  showToast(toast: ToastState): void
}): React.JSX.Element {
  const { confirm, ConfirmPortal } = useConfirm()
  const [editingId, setEditingId] = useState<string>()
  const [title, setTitle] = useState('')
  const [tag, setTag] = useState('全文语感')
  const [note, setNote] = useState('')
  const [excerpt, setExcerpt] = useState('')
  const [busy, setBusy] = useState(false)
  const [articles, setArticles] = useState<ArticleSummary[]>([])
  const [pickingArticleId, setPickingArticleId] = useState('')

  const tagPresets = ['全文语感', '开头范本', '论证风格', '收尾节奏']

  useEffect(() => {
    let alive = true
    void window.moliu.articles.listSummaries({ accountId: account.id, limit: 20 })
      .then((result) => { if (alive) setArticles(result.items) })
      .catch(() => undefined)
    return () => { alive = false }
  }, [account.id])

  const enabledSamples = account.styleSamples.filter((sample) => sample.enabled)
  const enabledChars = enabledSamples.reduce((sum, sample) => sum + sample.excerpt.trim().length, 0)
  const overBudget = enabledChars > DEFAULT_STYLE_SAMPLE_CHAR_BUDGET

  function resetForm(): void {
    setEditingId(undefined)
    setTitle('')
    setTag('全文语感')
    setNote('')
    setExcerpt('')
    setPickingArticleId('')
  }

  function startEdit(sample: AccountStyleSample): void {
    setEditingId(sample.id)
    setTitle(sample.title)
    setTag(sample.tag || '全文语感')
    setNote(sample.note)
    setExcerpt(sample.excerpt)
  }

  async function importFromArticle(articleId: string): Promise<void> {
    setPickingArticleId(articleId)
    if (!articleId) return
    try {
      const full = await window.moliu.articles.get(articleId)
      if (!full) return
      const heading = full.rawMarkdown.match(/^#\s+(.+)$/m)?.[1]?.trim() || '代表作节选'
      const body = full.rawMarkdown.replace(/^#\s+.+\r?\n+/, '').trim()
      setTitle(heading.slice(0, 120))
      setExcerpt(body.slice(0, 1500))
      showToast({ type: 'info', message: '已载入文章前 1500 字，可精简最满意的段落后保存' })
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    }
  }

  async function save(): Promise<void> {
    if (!title.trim() || !excerpt.trim()) return
    setBusy(true)
    try {
      await window.moliu.accounts.saveStyleSample({
        id: editingId,
        profileId: account.id,
        title,
        tag,
        note,
        excerpt,
        enabled: true
      })
      resetForm()
      onChanged()
      showToast({ type: 'success', message: editingId ? '标杆样文已更新' : '标杆样文已加入账号风格库' })
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    } finally {
      setBusy(false)
    }
  }

  async function toggleEnabled(sample: AccountStyleSample): Promise<void> {
    setBusy(true)
    try {
      await window.moliu.accounts.saveStyleSample({
        id: sample.id,
        profileId: account.id,
        title: sample.title,
        tag: sample.tag,
        note: sample.note,
        excerpt: sample.excerpt,
        enabled: !sample.enabled,
        sortOrder: sample.sortOrder
      })
      onChanged()
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    } finally {
      setBusy(false)
    }
  }

  async function remove(sample: AccountStyleSample): Promise<void> {
    if (!(await confirm({ title: '删除标杆样文', message: `「${sample.title}」删除后，后续写作不再参考这篇样文的语感。`, danger: true, confirmLabel: '删除' }))) return
    try {
      await window.moliu.accounts.removeStyleSample(sample.id)
      if (editingId === sample.id) resetForm()
      onChanged()
      showToast({ type: 'success', message: '标杆样文已删除' })
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    }
  }

  return (
    <section className="panel dimension-panel">
      <div className="section-heading">
        <div>
          <h3>标杆样文库</h3>
          <p className="micro-copy">放 2~3 篇最满意的代表作或经典段落，写作与框架生成时自动注入语感参考（仅学风格，不复用事实）。</p>
        </div>
        <span className={`badge ${overBudget ? 'warning' : 'neutral'}`}>
          已启用 {enabledSamples.length} 篇 · {enabledChars} / {DEFAULT_STYLE_SAMPLE_CHAR_BUDGET} 字
        </span>
      </div>
      {overBudget && (
        <p className="inline-alert" role="status">
          当前启用样文总字数超出 {DEFAULT_STYLE_SAMPLE_CHAR_BUDGET} 字注入预算，生成时将按顺序截断保留前 {DEFAULT_STYLE_SAMPLE_CHAR_BUDGET} 字；建议精简摘录或停用部分样文。
        </p>
      )}
      <div className="dimension-add-column">
        {articles.length > 0 && !editingId && (
          <div className="dimension-add-row sample-import-row">
            <label className="field dimension-add-main">
              <span>从本号已有文章导入（可选）</span>
              <Select
                value={pickingArticleId}
                onChange={(value) => void importFromArticle(value)}
                ariaLabel="从本号已有文章导入样文"
                placeholder="选择一篇代表作自动截取前 1500 字…"
                options={[{ value: '', label: '手动粘贴样文' }, ...articles.map((article) => ({ value: article.id, label: article.title }))]}
              />
            </label>
          </div>
        )}
        <div className="dimension-add-row">
          <label className="field">
            <span>类型标签</span>
            <Select value={tag} onChange={setTag} ariaLabel="样文标签" options={tagPresets.map((name) => ({ value: name, label: name }))} />
          </label>
          <label className="field dimension-add-main">
            <span>样文标题</span>
            <input
              name="sampleTitle"
              autoComplete="off"
              value={title}
              maxLength={120}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="例：别再拿 AI 当打字机（爆款开头与结尾示范）"
            />
          </label>
        </div>
        <div className="dimension-add-row sample-excerpt-row">
          <label className="field dimension-add-main">
            <span>参考重点（可选）</span>
            <input
              name="sampleNote"
              autoComplete="off"
              value={note}
              maxLength={300}
              onChange={(event) => setNote(event.target.value)}
              placeholder="例：学习短句收尾节奏和克制反问，不要用煽情口号"
            />
          </label>
        </div>
        <div className="dimension-add-row sample-excerpt-row">
          <label className="field dimension-add-main">
            <span>样文摘录（建议每篇 500~1500 字）</span>
            <textarea
              name="sampleExcerpt"
              autoComplete="off"
              rows={6}
              maxLength={8000}
              value={excerpt}
              onChange={(event) => setExcerpt(event.target.value)}
              placeholder="粘贴最能代表你这个账号真实语感的文章片段…"
            />
          </label>
          <div className="sample-form-actions">
            <small className="micro-copy">当前 {excerpt.trim().length} 字</small>
            {editingId && (
              <button className="button ghost" disabled={busy} onClick={resetForm}>取消编辑</button>
            )}
            <button className="button primary" disabled={busy || !title.trim() || !excerpt.trim()} onClick={() => void save()}>
              <Save size={16} />{editingId ? '保存修改' : '保存样文'}
            </button>
          </div>
        </div>
      </div>
      <div className="dimension-list">
        {account.styleSamples.map((sample) => (
          <div key={sample.id} className={`dimension-item sample-item ${sample.enabled ? '' : 'sample-disabled'}`}>
            <span className={`badge ${sample.enabled ? 'primary' : 'neutral'}`}>{sample.tag}</span>
            <span className="dimension-item-main">
              <strong>{sample.title}</strong>
              {sample.note && <small>参考重点：{sample.note}</small>}
              <p className="sample-excerpt-preview">{sample.excerpt.slice(0, 220)}{sample.excerpt.length > 220 ? '…' : ''}</p>
              <small className="dimension-item-date">{sample.excerpt.trim().length} 字 · {sample.enabled ? '写作时自动注入' : '已停用'}</small>
            </span>
            <div className="sample-item-actions">
              <button className="button ghost compact" disabled={busy} onClick={() => void toggleEnabled(sample)}>
                {sample.enabled ? '停用' : '启用'}
              </button>
              <button className="icon-button" title="编辑" aria-label="编辑样文" onClick={() => startEdit(sample)}>
                <Pencil size={16} />
              </button>
              <button className="icon-button danger" title="删除" aria-label="删除样文" onClick={() => void remove(sample)}>
                <Trash2 size={16} />
              </button>
            </div>
          </div>
        ))}
        {!account.styleSamples.length && <p className="micro-copy">还没有标杆样文；放 2~3 篇你最满意的代表作片段，AI 写作会立刻更贴近你的口吻。</p>}
      </div>
      {ConfirmPortal}
    </section>
  )
}

function GeneratedFields({
  fields,
  locked,
  onChange,
  onAdd,
  onRemove
}: {
  fields: AccountField[]
  locked: boolean
  onChange(fields: AccountField[]): void
  onAdd(): void
  onRemove(id: string): void
}): React.JSX.Element {
  function update(id: string, patch: Partial<AccountField>): void {
    onChange(fields.map((field) => field.id === id ? { ...field, ...patch } : field))
  }

  return (
    <div className="generated-fields">
      {fields.map((field, index) => (
        <div className={`generated-field${['核心定位', '核心定位与写作主张'].includes(field.name.trim()) ? ' generated-field-primary' : ''}`} key={field.id}>
          <div>
            <div className="field-name-row">
              {locked ? <strong>{field.name}</strong> : (
                <>
                  <input
                    className="field-name-input"
                    title="点击编辑字段名称"
                    name="fieldName"
                    autoComplete="off"
                    value={field.name}
                    onChange={(event) => update(field.id, { name: event.target.value })}
                    aria-label={`字段 ${index + 1} 名称`}
                  />
                  <button type="button" className="icon-button danger field-remove" onClick={() => onRemove(field.id)} title="删除字段" aria-label={`删除字段：${field.name || index + 1}`}>
                    <Trash2 size={16} />
                  </button>
                </>
              )}
            </div>
            <textarea
              name="fieldValue"
              autoComplete="off"
              value={field.value}
              readOnly={locked}
              onChange={(event) => update(field.id, { value: event.target.value })}
              placeholder="填写内容"
              aria-label={`${field.name || `字段 ${index + 1}`}内容`}
            />
            {/* 账号名常被整句想法占位：锁定前就地提醒精简，避免后续到处显示一长串 */}
            {field.name.trim() === '账号名称' && !locked && field.value.trim().length > 20 && (
              <p className="field-name-hint" role="note">账号名较长，建议精简成好记的名字再锁定，它会显示在创作和发布各处。</p>
            )}
          </div>
        </div>
      ))}
      {!locked && (
        <button className="add-field-button" onClick={onAdd}><Plus size={16} />添加自定义字段</button>
      )}
    </div>
  )
}

function newCustomField(): AccountField {
  return {
    id: crypto.randomUUID(),
    name: '自定义字段',
    value: '',
    isDefault: false
  }
}

/** 向导答案 → 基线定位字段（按七问顺序映射默认字段；来源标注 user） */
function baselineFieldsFromAnswers(answers: WizardAnswer[]): AccountField[] {
  const mapping = ['账号名称', '领域', '目标受众', '写作风格', 'IP人设', '差异化定位', '价值主张']
  return DEFAULT_ACCOUNT_FIELD_NAMES.map((name) => {
    const index = mapping.indexOf(name)
    const answer = index >= 0 ? answers[index]?.answer.trim() ?? '' : ''
    return {
      id: crypto.randomUUID(),
      name,
      value: name === '账号名称' && !answer ? '未命名账号' : answer,
      isDefault: true,
      source: 'user' as const
    }
  })
}

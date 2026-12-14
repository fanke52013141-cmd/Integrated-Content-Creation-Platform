import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import type { AccountLayoutDraft, AccountLayoutTemplate, AccountLayoutVersion, ArticleSummary, LayoutPreviewResult, LayoutStyleConfig, LayoutThemeInfo } from '../../../../shared/contracts'
import { DEFAULT_STYLE_CONFIG, LAYOUT_ENGINE, normalizeStyleConfig, sameStyleConfig, styleForReflow, styleFromPreset } from '../../../../shared/layout-config'
import { WECHAT_LAYOUT_SAMPLE_OPTIONS } from '../../../../shared/wechat-layout-samples'
import { errorMessage, formatFullDate } from '../../lib'
import type { ToastState } from '../Toast'
import { useConfirm } from '../useConfirm'
import { Select } from '../Select'
import { TemplateStyleEditor, useTemplatePreviewSelection } from './TemplateStyleEditor'
import { LayoutThemePicker } from './LayoutThemePicker'
import { LayoutTemplateLibrary } from './LayoutTemplateLibrary'
import { FlowPreviewFrame } from './FlowPreviewFrame'
import { layoutPreviewDocument } from './preview-document'

interface EditingLayout {
  themeId: string
  styleConfig: LayoutStyleConfig
  customCss: string
  baseVersionId: string | null
}
interface WorkingCopy extends EditingLayout { revision: number; styleEngine?: string }

function sameEditing(left: EditingLayout, right: EditingLayout): boolean {
  return left.themeId === right.themeId && left.customCss === right.customCss && left.baseVersionId === right.baseVersionId && sameStyleConfig(left.styleConfig, right.styleConfig)
}

function readWorkingCopy(key: string): WorkingCopy | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) ?? 'null') as WorkingCopy | null
    if (!value || typeof value.themeId !== 'string' || !value.styleConfig || typeof value.styleConfig !== 'object' || typeof value.customCss !== 'string' || !Number.isInteger(value.revision) || !(value.baseVersionId === null || typeof value.baseVersionId === 'string')) return null
    return { ...value, styleConfig: styleForReflow(value.styleConfig, value.styleEngine ?? 'mly-layout-v7', 'wechat') }
  } catch { return null }
}

function clearWorkingCopy(key: string): void {
  try { sessionStorage.removeItem(key) } catch { /* 浏览器存储不可用时不影响数据库草稿 */ }
}

export function AccountLayoutPanel({ accountId, accountName, showToast, onDirtyChange }: {
  accountId: string
  accountName: string
  showToast(toast: ToastState): void
  onDirtyChange(dirty: boolean): void
}): React.JSX.Element {
  const { confirm, ConfirmPortal } = useConfirm()
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [reloadToken, setReloadToken] = useState(0)
  const [busy, setBusy] = useState(false)
  const [themes, setThemes] = useState<LayoutThemeInfo[]>([])
  const [articles, setArticles] = useState<ArticleSummary[]>([])
  const [active, setActive] = useState<AccountLayoutVersion | null>(null)
  const [versions, setVersions] = useState<AccountLayoutVersion[]>([])
  const [draft, setDraft] = useState<AccountLayoutDraft | null>(null)
  const [themeId, setThemeId] = useState('editorial')
  const [styleConfig, setStyleConfig] = useState<LayoutStyleConfig>(DEFAULT_STYLE_CONFIG)
  const [customCss, setCustomCss] = useState('')
  const [baseVersionId, setBaseVersionId] = useState<string | null>(null)
  const [saved, setSaved] = useState<EditingLayout | null>(null)
  const [recovery, setRecovery] = useState<WorkingCopy | null>(null)
  const [previewSource, setPreviewSource] = useState('sample')
  const [previewVersion, setPreviewVersion] = useState<'editing' | 'active'>('editing')
  const [deviceWidth, setDeviceWidth] = useState(375)
  const [preview, setPreview] = useState<LayoutPreviewResult | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewError, setPreviewError] = useState('')
  const { section, setSection, onPreviewLoad } = useTemplatePreviewSelection()
  const storageKey = `moliu:account-layout-working:${accountId}:wechat`
  const editing = useMemo(() => ({ themeId, styleConfig, customCss, baseVersionId }), [themeId, styleConfig, customCss, baseVersionId])
  const dirty = !loading && Boolean(saved && !sameEditing(saved, editing))
  const baselineChanged = !loading && baseVersionId !== (active?.id ?? null)
  const canActivate = !active || active.themeId !== themeId || (active.customCss ?? '') !== customCss || !sameStyleConfig(active.styleConfig, styleConfig)

  function applyEditing(value: EditingLayout): void {
    setThemeId(value.themeId)
    setStyleConfig(normalizeStyleConfig(value.styleConfig))
    setCustomCss(value.customCss)
    setBaseVersionId(value.baseVersionId)
  }

  function selectTheme(next: string): void {
    setThemeId(next)
    setPreviewVersion('editing')
  }

  const updateStyles: typeof setStyleConfig = (next) => {
    setStyleConfig(next)
    setPreviewVersion('editing')
  }

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setLoadError('')
    setPreview(null)
    void Promise.all([
      window.moliu.layouts.themes(),
      window.moliu.layouts.getAccountDefault(accountId, 'wechat'),
      window.moliu.layouts.listAccountVersions(accountId, 'wechat'),
      window.moliu.layouts.getAccountDraft(accountId, 'wechat'),
      // 摘要接口按账号过滤（原 list() 全量拉含全文 JOIN，版式预览只需要标题与 id）
      window.moliu.articles.listSummaries({ accountId, limit: 200 })
    ]).then(([nextThemes, current, history, nextDraft, nextArticles]) => {
      if (cancelled) return
      setThemes(nextThemes)
      setActive(current)
      setVersions(history)
      setDraft(nextDraft)
      setArticles(nextArticles.items)
      setPreviewSource(sourceId => WECHAT_LAYOUT_SAMPLE_OPTIONS.some(sample => sample.value === sourceId) || nextArticles.items.some(article => article.id === sourceId) ? sourceId : 'sample')
      if (!current) setPreviewVersion('editing')
      const source = nextDraft ?? current
      const initial: EditingLayout = { themeId: source?.themeId ?? 'editorial', styleConfig: normalizeStyleConfig(source?.styleConfig), customCss: source?.customCss ?? '', baseVersionId: nextDraft ? nextDraft.baseVersionId : current?.id ?? null }
      setSaved(initial)
      const local = readWorkingCopy(storageKey)
      if (local && local.revision === (nextDraft?.revision ?? 0)) {
        applyEditing(local)
        setRecovery(null)
      } else {
        applyEditing(initial)
        setRecovery(local)
      }
    }).catch((error) => { if (!cancelled) setLoadError(errorMessage(error)) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [accountId, reloadToken])

  useEffect(() => {
    onDirtyChange(dirty)
    return () => onDirtyChange(false)
  }, [dirty, onDirtyChange])

  useEffect(() => {
    if (loading || loadError) return
    try {
      if (dirty) sessionStorage.setItem(storageKey, JSON.stringify({ ...editing, styleEngine: LAYOUT_ENGINE, revision: draft?.revision ?? 0 }))
      else if (!recovery) sessionStorage.removeItem(storageKey)
    } catch { /* 显式保存草稿仍使用主进程存储 */ }
    const preventExit = (event: BeforeUnloadEvent): void => { if (dirty) { event.preventDefault(); event.returnValue = '' } }
    window.addEventListener('beforeunload', preventExit)
    return () => window.removeEventListener('beforeunload', preventExit)
  }, [loading, loadError, dirty, editing, draft?.revision, recovery, storageKey])

  useEffect(() => {
    if (loading || loadError) return
    let cancelled = false
    setPreviewLoading(true)
    const timer = window.setTimeout(() => {
      const target = previewVersion === 'active' && active ? active : { themeId, styleConfig, customCss }
      const input = { platform: 'wechat' as const, themeId: target.themeId, styleConfig: target.styleConfig, customCss: target.customCss }
      const sample = WECHAT_LAYOUT_SAMPLE_OPTIONS.find(option => option.value === previewSource)
      const pending = previewSource === 'sample' || sample
        ? window.moliu.layouts.previewSample({ ...input, sampleId: sample?.value })
        : window.moliu.layouts.previewArticle({ ...input, articleId: previewSource })
      void pending.then((result) => {
        if (cancelled) return
        setPreview(result)
        setPreviewError('')
      }).catch((error) => { if (!cancelled) setPreviewError(errorMessage(error)) })
        .finally(() => { if (!cancelled) setPreviewLoading(false) })
    }, 250)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [loading, loadError, themeId, styleConfig, customCss, previewSource, previewVersion, active])

  async function persistDraft(): Promise<AccountLayoutDraft> {
    const result = await window.moliu.layouts.saveAccountDraft({ accountId, platform: 'wechat', themeId, styleConfig, customCss: customCss || undefined, baseVersionId, expectedRevision: draft?.revision ?? 0 })
    setDraft(result)
    setSaved(editing)
    setRecovery(null)
    return result
  }

  async function saveDraft(): Promise<void> {
    setBusy(true)
    try { await persistDraft(); showToast({ type: 'success', message: '版式草稿已保存，后续文章仍沿用当前启用版本' }) }
    catch (error) { showToast({ type: 'error', message: errorMessage(error) }) }
    finally { setBusy(false) }
  }

  async function activate(): Promise<void> {
    setBusy(true)
    try {
      const target = dirty || !draft ? await persistDraft() : draft
      const version = await window.moliu.layouts.activateAccountDraft(accountId, 'wechat', target.revision)
      clearWorkingCopy(storageKey)
      setRecovery(null)
      setReloadToken((value) => value + 1)
      showToast({ type: 'success', message: `「${accountName}」公众号版式 V${version.versionNumber} 已启用，后续新排版稿自动套用` })
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
      try { setActive(await window.moliu.layouts.getAccountDefault(accountId, 'wechat')) } catch { /* 保留当前编辑，仍可手动重读 */ }
    }
    finally { setBusy(false) }
  }

  async function reload(): Promise<void> {
    if (dirty && !(await confirm({ title: '重新读取版式？', message: '当前未保存参数将被放弃，已保存草稿和启用版本会重新读取。', confirmLabel: '重新读取' }))) return
    clearWorkingCopy(storageKey)
    setReloadToken((value) => value + 1)
  }

  async function updateBase(): Promise<void> {
    setBusy(true)
    try {
      const [current, history] = await Promise.all([window.moliu.layouts.getAccountDefault(accountId, 'wechat'), window.moliu.layouts.listAccountVersions(accountId, 'wechat')])
      setActive(current)
      setVersions(history)
      setBaseVersionId(current?.id ?? null)
      showToast({ type: 'success', message: '已更新启用基准并保留当前编辑参数，请检查预览后启用' })
    } catch (error) { showToast({ type: 'error', message: errorMessage(error) }) }
    finally { setBusy(false) }
  }

  async function importPreset(): Promise<void> {
    if (dirty && !(await confirm({ title: '载入版式包？', message: '将替换当前未保存参数，账号已启用版本不会立即改变。', confirmLabel: '选择版式包' }))) return
    setBusy(true)
    try {
      const bundle = await window.moliu.app.importLayoutPreset()
      if (!bundle) return
      setPreviewVersion('editing')
      applyEditing({ themeId: bundle.themeId, styleConfig: styleFromPreset(bundle, 'wechat'), customCss: bundle.customCss ?? '', baseVersionId: active?.id ?? null })
      setRecovery(null)
    } catch (error) { showToast({ type: 'error', message: errorMessage(error) }) }
    finally { setBusy(false) }
  }

  async function exportPreset(): Promise<void> {
    setBusy(true)
    try {
      const result = await window.moliu.app.exportLayoutPreset({ themeId, styleConfig, ...(customCss ? { customCss } : {}) })
      if (result.path) showToast({ type: 'success', message: `版式包已导出：${result.path}` })
    } catch (error) { showToast({ type: 'error', message: errorMessage(error) }) }
    finally { setBusy(false) }
  }

  async function loadVersion(version: AccountLayoutVersion): Promise<void> {
    if (dirty && !(await confirm({ title: '载入历史版式？', message: '将替换当前未保存参数。启用时会创建新版本，历史稿保持原样。', confirmLabel: '载入参数' }))) return
    applyEditing({ themeId: version.themeId, styleConfig: version.styleConfig, customCss: version.customCss ?? '', baseVersionId: active?.id ?? null })
    setPreviewVersion('editing')
  }

  async function startTemplate(): Promise<void> {
    if (dirty && !(await confirm({ title: '新建模板？', message: '将清空当前未保存的样式调整。已启用的账号版式仍可从历史载入。', confirmLabel: '新建模板' }))) return
    applyEditing({ themeId: 'minimal', styleConfig: DEFAULT_STYLE_CONFIG, customCss: '', baseVersionId: active?.id ?? null })
    setRecovery(null)
    setPreviewVersion('editing')
  }

  async function loadTemplate(template: AccountLayoutTemplate): Promise<void> {
    if (dirty && !(await confirm({ title: '载入模板？', message: '将替换当前未保存的样式调整。账号已启用版式保留当前版本。', confirmLabel: '载入模板' }))) return
    applyEditing({ themeId: template.themeId, styleConfig: template.styleConfig, customCss: template.customCss ?? '', baseVersionId: active?.id ?? null })
    setRecovery(null)
    setPreviewVersion('editing')
  }

  if (loading) return <section className="panel"><p>正在读取公众号版式…</p></section>
  if (loadError) return <section className="panel"><p role="alert">读取版式失败：{loadError}</p><button className="button secondary" onClick={() => setReloadToken((value) => value + 1)}>重试</button></section>

  return <section className="account-layout-panel">
    <header className="account-layout-heading">
      <div><h3>{accountName} · 公众号模板工作台</h3><p className="micro-copy">{active ? `当前启用 V${active.versionNumber} · ${formatFullDate(active.createdAt)}` : '尚未启用专属版式，文章暂用系统默认主题'}{dirty ? ' · 有未保存编辑' : draft ? ' · 编辑草稿已保存' : ''}</p></div>
      <div className="layout-style-actions">
        <button className="button secondary compact" disabled={busy} onClick={() => void startTemplate()}>从基础版式新建</button>
        <button className="button ghost compact" disabled={busy} onClick={() => void reload()}>重新读取</button>
        <button className="button secondary compact" disabled={busy || (!dirty && Boolean(draft))} onClick={() => void saveDraft()}>保存草稿</button>
        <button className="button primary compact" disabled={busy || !canActivate || baselineChanged} onClick={() => void activate()}>{busy ? '正在保存…' : '启用为新版本'}</button>
      </div>
    </header>
    {baselineChanged && <div className="account-layout-notice" role="status"><span>编辑草稿基于旧版式；更新基准保留当前参数并创建新版本。</span><button className="button secondary compact" disabled={busy} onClick={() => void updateBase()}>更新启用基准</button></div>}
    {recovery && <div className="account-layout-notice"><span>本窗口有一份未保存编辑，与已保存草稿版本不同。</span><button className="button secondary compact" disabled={busy} onClick={() => { applyEditing(recovery); setRecovery(null) }}>恢复本窗口编辑</button></div>}
    <div className="account-layout-designer">
      <div className="panel account-layout-controls">
        <details className="account-layout-history">
          <summary>我的模板</summary>
          <LayoutTemplateLibrary key={accountId} accountId={accountId} editing={editing} disabled={busy} onLoad={loadTemplate} showToast={showToast} />
        </details>
        <label className="field"><span>基础主题</span><LayoutThemePicker label="基础主题" value={themeId} disabled={busy} onChange={selectTheme} themes={themes} /></label>
        {customCss && <p className="micro-copy">{themeId === 'custom' ? '旧版自定义主题暂不能导出；请先选择内置基础主题。' : '已保留自定义 CSS。导出版式包时会同时检查并保留这些规则。'}</p>}
        <TemplateStyleEditor value={styleConfig} onChange={updateStyles} disabled={busy} platform="wechat" themes={themes} themeId={themeId} section={section} onSectionChange={setSection} />
        <div className="layout-style-actions"><button className="button ghost compact" disabled={busy} onClick={() => void importPreset()}>导入版式包</button><button className="button ghost compact" disabled={busy || themeId === 'custom'} title={themeId === 'custom' ? '请先选择内置基础主题' : undefined} onClick={() => void exportPreset()}>导出当前参数</button></div>
        <p className="micro-copy">启用后仅影响新生成的排版稿。</p>
        <details className="account-layout-history"><summary>已启用版本历史 · {versions.length}</summary>{versions.map((version) => <div className="layout-style-history-row" key={version.id}><span><strong>V{version.versionNumber}{version.id === active?.id ? ' · 当前启用' : ''}</strong><small>{formatFullDate(version.createdAt)}</small></span><button className="button ghost compact" disabled={busy} onClick={() => void loadVersion(version)}>载入参数</button></div>)}</details>
      </div>
      <div className="panel account-layout-preview">
        {active && <div className="layout-style-actions" role="group" aria-label="同文对照">
          <button className="button secondary compact" aria-pressed={previewVersion === 'editing'} onClick={() => { if (previewVersion !== 'editing') { setPreview(null); setPreviewVersion('editing') } }}>正在编辑</button>
          <button className="button secondary compact" aria-pressed={previewVersion === 'active'} onClick={() => { if (previewVersion !== 'active') { setPreview(null); setPreviewVersion('active') } }}>已启用 V{active.versionNumber}</button>
        </div>}
        <div className="account-layout-preview-options">
          <label className="field"><span>预览内容</span><Select detailed="stacked" ariaLabel="预览内容" value={previewSource} onChange={setPreviewSource} options={[{value:'sample',label:'标准组件样稿'}, ...WECHAT_LAYOUT_SAMPLE_OPTIONS, ...articles.map(article => ({value:article.id,label:article.title}))]} /></label>
          <label className="field"><span>近似设备宽度</span><Select ariaLabel="近似设备宽度" value={String(deviceWidth)} onChange={value => setDeviceWidth(Number(value))} options={[{value:'320',label:'窄屏 320px'},{value:'375',label:'标准 375px'},{value:'430',label:'宽屏 430px'}]} /></label>
        </div>
        <p className="micro-copy" role="status">{previewLoading ? '正在更新预览…' : previewError ? '当前参数未能生成预览' : '预览仅供参考；实际微信效果仍需实机验收。'}</p>
        {previewError && <p className="account-layout-error" role="alert">{previewError}</p>}
        {preview && <div className="account-layout-viewport">
          <div className="layout-device" style={{ '--layout-device-width': `${deviceWidth}px` } as CSSProperties}>
            <FlowPreviewFrame className="layout-preview-frame" title={`${accountName}公众号版式设计预览`} onLoad={previewVersion === 'editing' ? onPreviewLoad : undefined} srcDoc={layoutPreviewDocument(preview.html)} />
          </div>
        </div>}
      </div>
    </div>
    {ConfirmPortal}
  </section>
}

import { PageHeader } from '../components/PageHeader'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Braces, Copy, FileCheck, GitCompareArrows, RotateCcw, X } from 'lucide-react'
import type { PromptDefSummary, PromptVersionInfo, ProviderSummary } from '../../../shared/contracts'
import type { RouteId } from '../components/Layout'
import { ModalBase } from '../components/ModalBase'
import { Select } from '../components/Select'
import { availableModels, decodeModelTarget, encodeModelTarget } from '../lib/models'
import type { ToastState } from '../components/Toast'
import { ImportDialog } from '../components/ImportDialog'
import { SourceBadge } from '../components/SourceBadge'
import { useConfirm } from '../components/useConfirm'
import { errorMessage } from '../lib'

interface DiffRow {
  kind: 'same' | 'add' | 'del'
  text: string
}

/** 轻量按行 LCS Diff，用于提示词版本历史对比 */
function diffPromptLines(beforeText: string, afterText: string): DiffRow[] {
  const a = beforeText.replace(/\r\n?/g, '\n').split('\n')
  const b = afterText.replace(/\r\n?/g, '\n').split('\n')
  const m = a.length
  const n = b.length
  if (m * n > 250_000) {
    return [...a.map(text => ({ kind: 'del' as const, text })), ...b.map(text => ({ kind: 'add' as const, text }))]
  }
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0))
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }
  const rows: DiffRow[] = []
  let i = 0
  let j = 0
  while (i < m && j < n) {
    if (a[i] === b[j]) { rows.push({ kind: 'same', text: a[i] }); i += 1; j += 1 }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { rows.push({ kind: 'del', text: a[i] }); i += 1 }
    else { rows.push({ kind: 'add', text: b[j] }); j += 1 }
  }
  while (i < m) { rows.push({ kind: 'del', text: a[i] }); i += 1 }
  while (j < n) { rows.push({ kind: 'add', text: b[j] }); j += 1 }
  return rows
}

const formatPromptDate = (value: string, includeTime = false): string => {
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return '—'
  return includeTime ? date.toLocaleString('zh-CN', { hour12: false }) : date.toLocaleDateString('zh-CN')
}

export function PromptsPage({ onNavigate, showToast }: { onNavigate?(route: RouteId): void; showToast(toast: ToastState): void }): React.JSX.Element {
  const { confirm, ConfirmPortal } = useConfirm()
  const [defs, setDefs] = useState<PromptDefSummary[]>([])
  const [selectedKey, setSelectedKey] = useState('')
  const [draft, setDraft] = useState('')
  const [note, setNote] = useState('')
  const [versions, setVersions] = useState<PromptVersionInfo[]>([])
  const [inspectVersion, setInspectVersion] = useState<PromptVersionInfo | null>(null)
  const [inspectMode, setInspectMode] = useState<'diff' | 'full'>('diff')
  const [busy, setBusy] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [providers, setProviders] = useState<ProviderSummary[]>([])
  const [bindingTarget, setBindingTarget] = useState('')
  const versionRequest = useRef(0)
  const models = availableModels(providers)

  const selected = useMemo(() => defs.find((d) => d.key === selectedKey), [defs, selectedKey])
  const savedTarget = selected?.modelBinding ? encodeModelTarget(selected.modelBinding.providerId, selected.modelBinding.modelId) : ''
  const dirty = selected ? draft !== selected.activeContent || bindingTarget !== savedTarget : false
  const protocolOverridden = Boolean(selected?.protocol && selected.protocolMarker && draft.includes(selected.protocolMarker))

  /** 返回最新列表：调用方需要把它传给 loadSelected，避免读到本渲染闭包里的旧 defs */
  const loadDef = async (): Promise<PromptDefSummary[]> => {
    const list = await window.moliu.prompts.list()
    setDefs(list)
    setSelectedKey((x) => (list.some((d) => d.key === x) ? x : list[0]?.key ?? ''))
    return list
  }

  const loadSelected = async (key: string, list?: PromptDefSummary[]): Promise<void> => {
    const d = (list ?? defs).find((x) => x.key === key)
    setDraft(d?.activeContent ?? '')
    setBindingTarget(d?.modelBinding ? encodeModelTarget(d.modelBinding.providerId, d.modelBinding.modelId) : '')
    setNote('')
    const request = ++versionRequest.current
    setVersions([])
    try {
      const next = await window.moliu.prompts.listVersions(key)
      if (request === versionRequest.current) setVersions(next)
    } catch (error) {
      if (request !== versionRequest.current) return
      showToast({ type: 'error', message: errorMessage(error) })
      setVersions([])
    }
  }

  useEffect(() => {
    void loadDef().catch((e) => showToast({ type: 'error', message: errorMessage(e) }))
    void window.moliu.providers.list().then(setProviders).catch((e) => showToast({ type: 'error', message: errorMessage(e) }))
  }, [])

  useEffect(() => {
    if (!selectedKey) return
    void loadSelected(selectedKey)
  }, [selectedKey])

  const reload = async (ok: string): Promise<void> => {
    const list = await loadDef()
    if (selectedKey) await loadSelected(selectedKey, list)
    showToast({ type: 'success', message: ok })
  }

  /** 切换提示词前拦截：有未保存修改时先确认，避免静默丢稿 */
  const switchTo = async (key: string): Promise<void> => {
    if (key === selectedKey) return
    if (dirty && !(await confirm({
      title: '有未保存的修改',
      message: `「${selected?.title ?? ''}」的修改还没有保存，切换将丢弃这些修改。`,
      danger: true,
      confirmLabel: '丢弃并切换'
    }))) return
    setSelectedKey(key)
  }

  const save = async (): Promise<void> => {
    if (!selectedKey || !dirty) return
    setBusy(true)
    try {
      await window.moliu.prompts.update({ key: selectedKey, content: draft, note: note.trim() || undefined, modelBinding: decodeModelTarget(bindingTarget) })
      await reload('提示词已保存为新版本')
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    } finally {
      setBusy(false)
    }
  }

  const restore = async (version: number): Promise<void> => {
    if (!selectedKey || !selected) return
    if (!(await confirm({ title: '回滚版本', message: `确认将「${selected.title}」回滚到 v${version}？当前激活版本会退回该版本内容。`, confirmLabel: '回滚' }))) return
    setBusy(true)
    try {
      await window.moliu.prompts.restore({ key: selectedKey, version })
      await reload(`已回滚到 v${version}`)
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    } finally {
      setBusy(false)
    }
  }

  const reset = async (): Promise<void> => {
    if (!selectedKey || !selected) return
    if (!(await confirm({ title: '重置为默认', message: `确认将「${selected.title}」重置回内置默认提示词？自定义内容会被覆盖。`, danger: true, confirmLabel: '重置' }))) return
    setBusy(true)
    try {
      await window.moliu.prompts.reset(selectedKey)
      await reload('已恢复为内置默认提示词')
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="page prompts-page">
      <PageHeader
        title={<>提示词 <SourceBadge source={selected?.importSource} /></>}
        actions={<>
          {onNavigate && (
            <button className="button ghost" onClick={() => onNavigate('reviews')} title="前往内容评审页管理多角色评审提示词">
              <FileCheck size={16} />评审角色
            </button>
          )}
          <button className="button secondary" onClick={() => setImportOpen(true)}>导入 JSON</button>
          <button className="button secondary" disabled={busy || !defs.length} onClick={() => void (async () => {
            setBusy(true)
            try {
              const result = await window.moliu.imports.export({ kind: 'prompt', format: 'json', ids: defs.map((def) => def.key) })
              showToast(result.path ? { type: 'success', message: `已导出提示词到 ${result.path}` } : { type: 'info', message: '已取消导出' })
            } catch (error) { showToast({ type: 'error', message: errorMessage(error) }) }
            finally { setBusy(false) }
          })()}>导出 JSON</button>
          <button className="button primary" onClick={() => void save()} disabled={!selected || busy || !dirty}>保存为新版本</button>
        </>}
      />

      <div className="provider-layout page-workspace">
        <div className="provider-list-column">
          <div className="prompt-list" role="tablist" aria-label="提示词列表">
            {defs.map((d) => (
              <button
                key={d.key}
                role="tab"
                aria-selected={selectedKey === d.key}
                className={`provider-card prompt-card ${selectedKey === d.key ? 'selected' : ''}`}
                onClick={() => void switchTo(d.key)}
              >
                <span className="prompt-card-copy">
                  <strong>{d.title}</strong>
                  <span className="prompt-card-meta">
                    <time dateTime={d.updatedAt}>{formatPromptDate(d.updatedAt)}</time>
                    <span className="prompt-version-tag">{d.activeVersion}.0</span>
                  </span>
                </span>
              </button>
            ))}
          </div>
        </div>

        <section className="panel provider-editor prompt-editor" aria-live="polite">
          {selected ? (
            <>
              <div className="editor-heading">
                <span />
                <div className="editor-title">
                  <div>
                    <h2>{selected.title}</h2>
                    {selected.description && <p className="prompt-desc">{selected.description}</p>}
                  </div>
                </div>
                <div className="editor-heading-actions">
                  {dirty && <span className="unsaved-dot">未保存</span>}
                  <button className="button secondary" onClick={() => void reset()} disabled={busy || selected.activeVersion === 1 && selected.versionCount === 1}>重置默认</button>
                </div>
              </div>

              <div className="prompt-edit-workspace">
              <div className="prompt-main">
              <label className="field"><span>绑定模型</span><Select ariaLabel="提示词默认模型" value={bindingTarget} onChange={setBindingTarget} options={[{ value: '', label: selected.key === 'account.generate' ? '使用默认文本模型' : '沿用生成页面的模型' }, ...models.map(({provider, model}) => ({value: encodeModelTarget(provider.id, model.modelId), label: model.displayName, hint: provider.displayName})), ...(bindingTarget && !models.some(({provider, model}) => encodeModelTarget(provider.id, model.modelId) === bindingTarget) ? [{value: bindingTarget, label: '绑定的模型已不可用，请重新选择'}] : [])]} /></label>
              <label className="field prompt-textarea">
                <span>生成要求</span>
                <textarea
                  name="promptContent"
                  autoComplete="off"
                  rows={16}
                  spellCheck={false}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                />
              </label>

              <label className="field prompt-note">
                <span>版本说明（可选）</span>
                <input name="promptNote" autoComplete="off" value={note} onChange={(e) => setNote(e.target.value)} placeholder="记录本次修改的原因或要点" />
              </label>
              {selected.protocol && (
                <section className="prompt-advanced" aria-label="输出格式协议">
                  <div className="prompt-advanced-head">
                    <div className="inline-section-heading">
                      输出格式协议（JSON / XML 结构）
                      <span className={`badge ${protocolOverridden ? 'warning' : 'neutral'}`} style={{ marginLeft: 8 }}>
                        {protocolOverridden ? '已在上方自定义' : '自动拼接'}
                      </span>
                    </div>
                    {!protocolOverridden && (
                      <button
                        type="button"
                        className="button ghost compact"
                        disabled={busy}
                        onClick={() => {
                          setDraft((current) => `${current.trimEnd()}\n\n${selected.protocol}`)
                          showToast({ type: 'info', message: '已复制到上方编辑区，微调时请保持 JSON/XML 字段结构一致' })
                        }}
                      >
                        <Copy size={14} />复制到上方自定义
                      </button>
                    )}
                  </div>
                  <p className="micro-copy">
                    {protocolOverridden
                      ? '检测到上方已包含协议标记，系统将按上方内容发送而不再重复拼接；请保持字段名与结构一致以免解析失败。'
                      : '平时只需修改上方业务要求，发送给模型时会自动拼接下方格式要求；如需微调字段说明，可点右上角「复制到上方自定义」。'}
                  </p>
                  <pre>{selected.protocol}</pre>
                </section>
              )}
              </div>
              <aside className="prompt-inspector">

              <div className="panel version-panel">
                <div className="version-panel-head">
                  <h3>版本历史</h3>
                </div>
                <div className="version-list">
                  {versions.map((v) => (
                    <div key={v.id} className={`prompt-history-row${v.version === selected.activeVersion ? ' current' : ''}`} aria-current={v.version === selected.activeVersion ? 'true' : undefined}>
                      <div className="prompt-history-top">
                        <time dateTime={v.createdAt}>{formatPromptDate(v.createdAt, true)}</time>
                        <span className="prompt-history-actions">
                          <button
                            type="button"
                            className="button ghost compact"
                            title="查看内容与差异对比"
                            onClick={() => { setInspectVersion(v); setInspectMode(v.version === selected.activeVersion ? 'full' : 'diff') }}
                          >
                            <GitCompareArrows size={13} />{v.version === selected.activeVersion ? '查看' : '对比'}
                          </button>
                          {v.version === selected.activeVersion ? (
                            <span className="prompt-version-tag">{v.version}.0</span>
                          ) : (
                            <button type="button" className="prompt-version-tag" title="回滚到此版本" aria-label={'回滚到 ' + v.version + '.0'} onClick={() => void restore(v.version)} disabled={busy}>{v.version}.0</button>
                          )}
                        </span>
                      </div>
                      <p className="prompt-history-note">
                        {v.note?.trim() || (v.source === 'builtin' ? '内置默认版本' : '未填写版本说明')}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
              </aside>
              </div>
            </>
          ) : (
            <div className="provider-empty">
              <Braces size={28} />
              <strong>暂无提示词</strong>
              <p>选择一个左侧提示词进行编辑</p>
            </div>
          )}
        </section>
      </div>
      <ModalBase
        open={Boolean(inspectVersion)}
        onClose={() => setInspectVersion(null)}
        titleId="prompt-diff-title"
        scrollBody
        className="prompt-diff-dialog"
      >
        {inspectVersion && selected && (
          <>
            <header>
              <div>
                <h2 id="prompt-diff-title">{selected.title} · v{inspectVersion.version}.0</h2>
                <p className="prompt-desc">
                  {formatPromptDate(inspectVersion.createdAt, true)} · {inspectVersion.note?.trim() || (inspectVersion.source === 'builtin' ? '内置默认版本' : '未填写版本说明')}
                </p>
              </div>
              <button className="icon-button" aria-label="关闭版本对比" onClick={() => setInspectVersion(null)}><X size={20} /></button>
            </header>
            <div className="workspace-tabs" role="tablist" aria-label="查看方式">
              <button type="button" role="tab" aria-selected={inspectMode === 'diff'} className={inspectMode === 'diff' ? 'active' : ''} onClick={() => setInspectMode('diff')}>
                与当前编辑区对比
              </button>
              <button type="button" role="tab" aria-selected={inspectMode === 'full'} className={inspectMode === 'full' ? 'active' : ''} onClick={() => setInspectMode('full')}>
                该版本完整内容
              </button>
            </div>
            {inspectMode === 'diff' ? (
              <div className="prompt-diff-box" aria-label="版本差异对比">
                {diffPromptLines(inspectVersion.content, draft).map((row, index) => (
                  <div key={index} className={`prompt-diff-line ${row.kind}`}>
                    <span className="diff-sign">{row.kind === 'add' ? '+' : row.kind === 'del' ? '-' : ' '}</span>
                    <span>{row.text || ' '}</span>
                  </div>
                ))}
              </div>
            ) : (
              <pre className="prompt-diff-box">{inspectVersion.content}</pre>
            )}
            <footer>
              <button className="button secondary" onClick={() => setInspectVersion(null)}>关闭</button>
              {inspectVersion.version !== selected.activeVersion && (
                <button
                  className="button primary"
                  disabled={busy}
                  onClick={() => {
                    const targetVersion = inspectVersion.version
                    setInspectVersion(null)
                    void restore(targetVersion)
                  }}
                >
                  <RotateCcw size={15} />回滚到 v{inspectVersion.version}.0
                </button>
              )}
            </footer>
          </>
        )}
      </ModalBase>
      <ImportDialog
        open={importOpen}
        kind="prompt"
        onClose={() => setImportOpen(false)}
        onImported={() => { void reload('提示词已导入') }}
        showToast={showToast}
      />
      {ConfirmPortal}
    </div>
  )
}

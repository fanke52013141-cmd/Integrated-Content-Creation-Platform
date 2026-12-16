import { PageHeader } from '../components/PageHeader'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Braces } from 'lucide-react'
import type { PromptDefSummary, PromptVersionInfo, ProviderSummary } from '../../../shared/contracts'
import { Select } from '../components/Select'
import { availableModels, decodeModelTarget, encodeModelTarget } from '../lib/models'
import type { ToastState } from '../components/Toast'
import { ImportDialog } from '../components/ImportDialog'
import { WritingSkills } from '../components/WritingSkills'
import { SourceBadge } from '../components/SourceBadge'
import { useConfirm } from '../components/useConfirm'
import { errorMessage } from '../lib'

const formatPromptDate = (value: string, includeTime = false): string => {
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return '—'
  return includeTime ? date.toLocaleString('zh-CN', { hour12: false }) : date.toLocaleDateString('zh-CN')
}

export function PromptsPage({ showToast, focusPromptKey, onReturnToLayouts }: {
  showToast(toast: ToastState): void
  focusPromptKey?: string
  onReturnToLayouts?(): void
}): React.JSX.Element {
  const { confirm, ConfirmPortal } = useConfirm()
  const [defs, setDefs] = useState<PromptDefSummary[]>([])
  const [selectedKey, setSelectedKey] = useState('')
  const [draft, setDraft] = useState('')
  const [note, setNote] = useState('')
  const [versions, setVersions] = useState<PromptVersionInfo[]>([])
  const [busy, setBusy] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [providers, setProviders] = useState<ProviderSummary[]>([])
  const [bindingTarget, setBindingTarget] = useState('')
  const versionRequest = useRef(0)
  const models = availableModels(providers)

  const selected = useMemo(() => defs.find((d) => d.key === selectedKey), [defs, selectedKey])
  const savedTarget = selected?.modelBinding ? encodeModelTarget(selected.modelBinding.providerId, selected.modelBinding.modelId) : ''
  const dirty = selected ? draft !== selected.activeContent || bindingTarget !== savedTarget : false

  /** 返回最新列表：调用方需要把它传给 loadSelected，避免读到本渲染闭包里的旧 defs */
  const loadDef = async (): Promise<PromptDefSummary[]> => {
    const list = await window.moliu.prompts.list()
    setDefs(list)
    setSelectedKey(current => list.some(d => d.key === current) ? current : list.find(d => d.key === focusPromptKey)?.key ?? list[0]?.key ?? '')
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
          {onReturnToLayouts && <button className="button secondary" disabled={busy || dirty} onClick={onReturnToLayouts}
            title={dirty ? '请先保存模型绑定和提示词修改' : undefined}>返回排版</button>}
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
                  </div>
                </div>
                <div className="editor-heading-actions">
                  {dirty && <span className="unsaved-dot">未保存</span>}
                  <button className="button secondary" onClick={() => void reset()} disabled={busy || selected.activeVersion === 1 && selected.versionCount === 1}>重置默认</button>
                </div>
              </div>

              <div className="prompt-edit-workspace">
              <div className="prompt-main">
              <label className="field"><span>绑定模型</span>
                <Select ariaLabel="提示词默认模型" value={bindingTarget} onChange={setBindingTarget} options={[
                  { value: '', label: selected.key === 'layout.plan' ? '不绑定，仅手动排版' : selected.key === 'account.generate' ? '使用默认文本模型' : '沿用生成页面的模型' },
                  ...models.map(({ provider, model }) => ({ value: encodeModelTarget(provider.id, model.modelId), label: model.displayName, hint: provider.displayName })),
                  ...(bindingTarget && !models.some(({ provider, model }) => encodeModelTarget(provider.id, model.modelId) === bindingTarget)
                    ? [{ value: bindingTarget, label: '绑定的模型已不可用，请重新选择' }] : [])
                ]} />
                {selected.key === 'layout.plan' && <small className="micro-copy">{models.length
                  ? '排版方案只使用这里绑定的模型。选择后请保存为新版本。'
                  : '请先在「模型配置」启用文本模型；未绑定时仍可手动排版。'}</small>}
              </label>
              <label className="field prompt-textarea">
                <span>{selected.key === 'article.generate' ? '写作 Agent 系统提示词' : '生成要求'}</span>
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
              {selected.key === 'article.generate' && <WritingSkills showToast={showToast} />}
              {selected.protocol && (
                <details className="prompt-advanced">
                  <summary>输出格式（只读）</summary>
                  <p className="micro-copy">生成时会自动附加以下格式要求，不需要手动修改。</p>
                  <pre style={{ whiteSpace: 'pre-wrap', fontSize: 12, margin: '8px 0 0', color: 'var(--text-secondary)' }}>{selected.protocol}</pre>
                </details>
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
                      <time dateTime={v.createdAt}>{formatPromptDate(v.createdAt, true)}</time>
                      {v.version === selected.activeVersion ? (
                        <span className="prompt-version-tag">{v.version}.0</span>
                      ) : (
                        <button type="button" className="prompt-version-tag" title="回滚到此版本" aria-label={'回滚到 ' + v.version + '.0'} onClick={() => void restore(v.version)} disabled={busy}>{v.version}.0</button>
                      )}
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

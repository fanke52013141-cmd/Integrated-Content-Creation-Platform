import { useEffect, useState } from 'react'
import type { AccountLayoutTemplate, AccountLayoutVersion, LayoutThemeInfo } from '../../../../shared/contracts'
import { errorMessage } from '../../lib'
import type { ToastState } from '../Toast'
import { LayoutTemplatePicker, matchesTemplate, type TemplateSettings } from './LayoutTemplatePicker'

/** 只读取已启用的版式及可用模板；不加载、修改或公开设计工作台的编辑草稿。 */
export function AccountTemplatePicker({ accountId, showToast, onDirtyChange }: {
  accountId: string
  onDirtyChange(dirty: boolean): void
  showToast(toast: ToastState): void
}): React.JSX.Element {
  const [active, setActive] = useState<AccountLayoutVersion | null>(null)
  const [themes, setThemes] = useState<LayoutThemeInfo[]>([])
  const [templates, setTemplates] = useState<AccountLayoutTemplate[]>([])
  const [selection, setSelection] = useState<TemplateSettings & { savedId?: string }>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [request, setRequest] = useState(0)
  const dirty = Boolean(selection && !matchesTemplate(active ?? { themeId: 'editorial', styleConfig: {} }, selection))
  useEffect(() => {
    onDirtyChange(dirty)
    return () => onDirtyChange(false)
  }, [dirty, onDirtyChange])
  useEffect(() => {
    let cancelled = false
    setError('')
    setSelection(undefined)
    void Promise.all([
      window.moliu.layouts.themes(),
      window.moliu.layouts.getAccountDefault(accountId, 'wechat'),
      window.moliu.layouts.listAccountTemplates(accountId)
    ]).then(([nextThemes, current, saved]) => {
      if (cancelled) return
      setThemes(nextThemes)
      setTemplates(saved)
      setActive(current)
      setSelection(current ?? { themeId: 'editorial', styleConfig: {} })
    }).catch(e => { if (!cancelled) setError(errorMessage(e)) })
    return () => { cancelled = true }
  }, [accountId, request])
  async function save(): Promise<void> {
    if (!selection || busy) return
    setBusy(true)
    try {
      const { themeId, styleConfig, customCss } = selection
      const version = await window.moliu.layouts.setAccountDefault({
        accountId, platform: 'wechat', themeId, styleConfig, customCss, expectedVersionId: active?.id ?? null
      })
      setActive(version)
      setSelection(version)
      showToast({ type: 'success', message: '默认模板已更新，已有排版稿保持不变' })
    } catch (e) {
      setError(errorMessage(e))
    } finally { setBusy(false) }
  }
  if (error) return <section className="panel"><p role="alert">{error}</p>
    <button className="button secondary" onClick={() => setRequest(x => x + 1)}>重新读取</button></section>
  if (!selection) return <section className="panel"><p role="status">正在读取模板…</p></section>
  return <section className="panel account-template-picker">
    <label className="field"><span>默认公众号模板</span>
      <LayoutTemplatePicker label="默认公众号模板" themes={themes} active={active} saved={templates} current={selection}
        savedId={selection.savedId} onChange={setSelection} disabled={busy} />
    </label>
    <button type="button" className="button primary" disabled={busy || Boolean(active && matchesTemplate(active, selection))}
      onClick={() => void save()}>{busy ? '正在保存…' : '设为默认模板'}</button>
  </section>
}

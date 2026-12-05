import { useEffect, useState } from 'react'
import type { AccountLayoutTemplate, SaveAccountLayoutTemplateInput } from '../../../../shared/contracts'
import { errorMessage } from '../../lib'
import { Select } from '../Select'
import type { ToastState } from '../Toast'
import { useConfirm } from '../useConfirm'

type TemplateStyle = Pick<AccountLayoutTemplate, 'themeId' | 'styleConfig' | 'customCss'>

function copyName(template: AccountLayoutTemplate, templates: AccountLayoutTemplate[]): string {
  const names = new Set(templates.map(item => item.name.toLowerCase()))
  let number = 1
  for (;;) {
    const suffix = number === 1 ? ' 副本' : ` 副本 ${number}`
    const name = template.name.slice(0, 80 - suffix.length) + suffix
    if (!names.has(name.toLowerCase())) return name
    number++
  }
}

export function LayoutTemplateLibrary({ accountId, editing, disabled, onLoad, showToast }: {
  accountId: string
  editing: TemplateStyle
  disabled: boolean
  onLoad(template: AccountLayoutTemplate): void | Promise<void>
  showToast(toast: ToastState): void
}): React.JSX.Element {
  const { confirm, ConfirmPortal } = useConfirm()
  const [templates, setTemplates] = useState<AccountLayoutTemplate[]>([])
  const [selectedId, setSelectedId] = useState('')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const selected = templates.find(template => template.id === selectedId)

  useEffect(() => {
    let alive = true
    setBusy(true)
    void window.moliu.layouts.listAccountTemplates(accountId).then(items => {
      if (alive) setTemplates(items)
    }).catch(error => {
      if (alive) showToast({ type: 'error', message: errorMessage(error) })
    }).finally(() => {
      if (alive) setBusy(false)
    })
    return () => { alive = false }
  }, [accountId, showToast])

  async function save(input: SaveAccountLayoutTemplateInput): Promise<void> {
    setBusy(true)
    try {
      const result = await window.moliu.layouts.saveAccountTemplate(input)
      setTemplates(items => [result, ...items.filter(item => item.id !== result.id)])
      setSelectedId(result.id)
      setName(result.name)
      showToast({ type: 'success', message: `模板「${result.name}」已保存` })
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    } finally { setBusy(false) }
  }

  async function remove(template: AccountLayoutTemplate): Promise<void> {
    if (!(await confirm({ title: '删除模板？', message: `删除「${template.name}」会移除模板库中的这份配置。已经生成的排版稿仍可查看。`, confirmLabel: '删除模板', danger: true }))) return
    setBusy(true)
    try {
      await window.moliu.layouts.removeAccountTemplate(accountId, template.id, template.revision)
      setTemplates(items => items.filter(item => item.id !== template.id))
      setSelectedId('')
      setName('')
      showToast({ type: 'success', message: '已删除模板' })
    } catch (error) {
      showToast({ type: 'error', message: errorMessage(error) })
    } finally { setBusy(false) }
  }

  const unavailable = disabled || busy
  return <section className="template-style-editor" aria-label="我的模板">
    <label className="field"><span>已保存模板</span><Select ariaLabel="已保存模板" value={selectedId}
      disabled={unavailable || !templates.length}
      options={[{ value: '', label: '选择模板' }, ...templates.map(template => ({ value: template.id, label: template.name }))]}
      onChange={id => { setSelectedId(id); setName(templates.find(template => template.id === id)?.name ?? '') }} /></label>
    <label className="field"><span>模板名称</span><input value={name} maxLength={80} disabled={unavailable}
      onChange={event => setName(event.target.value)} placeholder="例如：实操教程" /></label>
    <div className="layout-style-actions">
      <button className="button secondary compact" disabled={unavailable || !name.trim()}
        onClick={() => void save({ accountId, name, themeId: editing.themeId, styleConfig: editing.styleConfig, customCss: editing.customCss })}>另存为新模板</button>
      {selected && <>
        <button className="button secondary compact" disabled={unavailable} onClick={() => void onLoad(selected)}>载入编辑区</button>
        <button className="button ghost compact" disabled={unavailable || !name.trim()}
          onClick={() => void save({ accountId, id: selected.id, expectedRevision: selected.revision, name, themeId: editing.themeId, styleConfig: editing.styleConfig, customCss: editing.customCss })}>更新所选模板</button>
        <button className="button ghost compact" disabled={unavailable}
          onClick={() => void save({ accountId, name: copyName(selected, templates), themeId: selected.themeId, styleConfig: selected.styleConfig, customCss: selected.customCss })}>复制模板</button>
        <button className="button danger compact" disabled={unavailable} onClick={() => void remove(selected)}>删除模板</button>
      </>}
    </div>
    {ConfirmPortal}
  </section>
}

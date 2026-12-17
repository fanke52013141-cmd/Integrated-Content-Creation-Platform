import { useEffect, useState } from 'react'
import { LoaderCircle, Plus, X } from 'lucide-react'
import type { Topic, TopicSchemaField } from '../../../shared/contracts'
import { errorMessage } from '../lib'
import { topicInputError, topicTitleField } from '../../../shared/topic-composer'
import { ModalBase } from './ModalBase'
import { orderTopicDialogFields } from '../topic-dialog-fields'
import type { ToastState } from './Toast'

const FALLBACK_FIELDS = ['选题主题', '核心观点', '读者价值']

interface ManualTopicDialogProps {
  open: boolean
  schema: TopicSchemaField[]
  accounts: { id: string; name: string }[]
  relatedHotIds: string[]
  initialTitle: string
  onClose(): void
  onSaved(topic: Topic): void
  showToast(toast: ToastState): void
}

/** 不依赖模型的手动选题：按当前字段模板生成空白表单。 */
export function ManualTopicDialog({ open, schema, accounts, relatedHotIds, initialTitle, onClose, onSaved, showToast }: ManualTopicDialogProps): React.JSX.Element {
  const names = orderTopicDialogFields(schema.length ? [...schema].sort((a, b) => a.sortOrder - b.sortOrder).map((field) => field.name) : FALLBACK_FIELDS)
  const titleField = topicTitleField(schema)
  const context = [accounts.map(({ name }) => name).join('、'), relatedHotIds.length ? `关联 ${relatedHotIds.length} 条热点` : ''].filter(Boolean).join(' · ')
  const [values, setValues] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) return
    setValues({ [titleField]: initialTitle })
    setBusy(false)
    setError('')
  }, [open, initialTitle, titleField])

  async function save(): Promise<void> {
    const fields = Object.fromEntries(names.map((name) => [name, (values[name] ?? '').trim()]))
    const title = fields[titleField]
    if (!title) { setError(`请填写“${titleField}”`); return }
    const inputError = topicInputError([title], relatedHotIds.length, accounts.length)
    if (inputError) { setError(inputError); return }
    setBusy(true); setError('')
    try {
      const topic = await window.moliu.topics.save({
        seedKeyword: title,
        accountIds: accounts.map(({ id }) => id),
        relatedHotIds,
        status: 'draft',
        source: 'manual',
        fields
      })
      showToast({ type: 'success', message: '手动选题已创建，可继续编辑或锁定' })
      onSaved(topic)
      onClose()
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <ModalBase open={open} onClose={onClose} titleId="manual-topic-title" className="manual-topic-dialog manual-topic-create-dialog">
      <header>
        <div>
          <h2 id="manual-topic-title">手动新建选题</h2>
        </div>
        <button className="icon-button" aria-label="关闭手动新建选题" onClick={onClose}><X size={20} /></button>
      </header>
      <div className="manual-topic-body">
        {context && <p className="micro-copy">{context}</p>}
        <div className="manual-topic-fields">
          {names.map((name, index) => (
            <label className={`field ${name === '目标读者' || name === '情绪基调' ? 'manual-topic-half' : ''}`} key={name}>
              <span>{name}{name === titleField ? '' : '（可选）'}</span>
              <textarea
                name={`manualTopic-${name}`}
                aria-label={name === titleField ? name : `${name}（可选）`}
                data-autofocus={index === 0 ? true : undefined}
                autoComplete="off"
                rows={name === titleField ? 2 : 3}
                value={values[name] ?? ''}
                onChange={(event) => setValues((current) => ({ ...current, [name]: event.target.value }))}
                placeholder={name === titleField ? '例如：为什么创作者应该先写框架，再写正文？' : undefined}
              />
            </label>
          ))}
        </div>
        {error && <p className="inline-alert" role="alert">{error}</p>}
      </div>
      <footer>
        <span />
        <div>
          <button className="button secondary" onClick={onClose} disabled={busy}>取消</button>
          <button className="button primary" onClick={() => void save()} disabled={busy}>
            {busy ? <LoaderCircle size={16} className="spin" /> : <Plus size={16} />}创建选题
          </button>
        </div>
      </footer>
    </ModalBase>
  )
}

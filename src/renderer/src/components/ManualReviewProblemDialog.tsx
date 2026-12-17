import { useState } from 'react'
import { LoaderCircle, Plus, X } from 'lucide-react'
import type { ManualReviewTarget, ReviewSeverity } from '../../../shared/contracts'
import { errorMessage } from '../lib'
import { ModalBase } from './ModalBase'
import { Select } from './Select'
import type { ToastState } from './Toast'

interface ManualReviewProblemDialogProps {
  target: ManualReviewTarget
  onClose(): void
  onSaved(): Promise<void>
  showToast(toast: ToastState): void
}

/** 人工补充评审问题：AI 之外的意见也能进入同一条采纳/改稿流程。 */
export function ManualReviewProblemDialog({ target, onClose, onSaved, showToast }: ManualReviewProblemDialogProps): React.JSX.Element {
  const [position, setPosition] = useState('全文')
  const [anchor, setAnchor] = useState('')
  const [severity, setSeverity] = useState<ReviewSeverity>('medium')
  const [issue, setIssue] = useState('')
  const [suggestion, setSuggestion] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function save(): Promise<void> {
    if (busy) return
    if (!issue.trim()) { setError('请填写问题'); return }
    setBusy(true); setError('')
    try {
      await window.moliu.reviews.addManualProblem({ ...target, position: position.trim() || '全文', anchor: anchor.trim() || undefined, severity, issue: issue.trim(), suggestion: suggestion.trim() || '请人工判断如何修改' })
      showToast({ type: 'success', message: '已添加一条人工评审问题' })
      onClose()
      await onSaved().catch(reason => showToast({ type: 'warning', message: '问题已保存，列表刷新失败：' + errorMessage(reason) }))
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <ModalBase open onClose={() => { if (!busy) onClose() }} titleId="manual-review-problem-title" className="manual-topic-dialog manual-review-dialog">
      <header>
        <div>
          <h2 id="manual-review-problem-title">手动添加评审问题</h2>
        </div>
        <button className="icon-button" aria-label="关闭手动添加问题" disabled={busy} onClick={onClose}><X size={20} /></button>
      </header>
      <div className="manual-topic-body">
        <div className="manual-topic-fields">
          <label className="field"><span>位置（可选）</span><input name="manualReviewPosition" autoComplete="off" value={position} maxLength={200} onChange={(event) => setPosition(event.target.value)} placeholder="例如：第二段 / 全文" /></label>
          <label className="field"><span>原文摘录（可选）</span><input name="manualReviewAnchor" autoComplete="off" value={anchor} maxLength={500} onChange={(event) => setAnchor(event.target.value)} placeholder="粘贴一段原文，手动改稿时可直接定位" /></label>
          <label className="field"><span>严重度</span>
            <Select ariaLabel="严重度" value={severity} onChange={(value) => setSeverity(value as ReviewSeverity)} options={[{value:'high',label:'高'},{value:'medium',label:'中'},{value:'low',label:'低'}]} />
          </label>
          <label className="field"><span>问题</span><textarea data-autofocus name="manualReviewIssue" autoComplete="off" rows={3} value={issue} maxLength={5000} onChange={(event) => setIssue(event.target.value)} placeholder="具体哪里有问题、读者会怎么误解…" /></label>
          <label className="field"><span>建议（可选）</span><textarea name="manualReviewSuggestion" autoComplete="off" rows={3} value={suggestion} maxLength={5000} onChange={(event) => setSuggestion(event.target.value)} placeholder="希望怎么改；留空时使用通用建议" /></label>
        </div>
        {error && <p className="inline-alert" role="alert">{error}</p>}
      </div>
      <footer>
        <div>
          <button className="button secondary" onClick={onClose} disabled={busy}>取消</button>
          <button className="button primary" onClick={() => void save()} disabled={busy}>
            {busy ? <LoaderCircle size={16} className="spin" /> : <Plus size={16} />}添加问题
          </button>
        </div>
      </footer>
    </ModalBase>
  )
}

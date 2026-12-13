import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import '../styles/pending-import.css'
import type { PendingImportDraft, PendingImportStage } from '../../../shared/contracts'
import { errorMessage, formatTimedDate } from '../lib'
import { layoutIdentityLabel } from '../../../shared/publish-layout'
import { ArticlePicker } from './ArticlePicker'
import { ModalBase } from './ModalBase'
import { useConfirm } from './useConfirm'
import { confirmPublishImport } from './publish-import-conflicts'

const EMPTY: PendingImportDraft = { body: '', material: '', articleId: '', articleVersionId: '', layoutId: '' }
const LABELS: Record<PendingImportStage, string> = {
  review: '评审意见 JSON',
  'visual-plan': '配图方案 JSON',
  'publish-form': '发布字段 JSON'
}
const APPLY_LABELS: Record<PendingImportStage, string> = {
  review: '应用评审意见',
  'visual-plan': '应用配图方案',
  'publish-form': '应用发布字段'
}
const EXAMPLES: Record<PendingImportStage, string> = {
  review: '{"problems":[{"position":"第一段","issue":"补充来源","severity":"medium"}]}',
  'visual-plan': '{"cover":{"prompt":"封面画面描述"},"inlineImages":[]}',
  'publish-form': '{"publishTitle":"发布标题","digest":"摘要"}'
}

export function PendingImport({ stage, onCompleted }: {
  stage: PendingImportStage
  onCompleted(result: { articleId: string; articleVersionId: string; layoutId: string; materialId: string }): void
}): React.JSX.Element {
  const api = window.moliu.imports
  const { confirm, ConfirmPortal } = useConfirm()
  const [saved, setSaved] = useState<PendingImportDraft[]>([])
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [draft, setDraft] = useState(EMPTY)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [layouts, setLayouts] = useState<Array<{ id: string; title: string }>>([])

  useEffect(() => {
    let active = true
    void api.listPending(stage).then(value => { if (active) setSaved(value) }).catch(reason => { if (active) setError(errorMessage(reason)) })
    return () => { active = false }
  }, [api, stage])

  async function chooseArticle(articleId: string, previousLayoutId = ''): Promise<void> {
    setBusy(true)
    setError('')
    try {
      const article = articleId ? await window.moliu.articles.get(articleId) : null
      const [items, themes] = stage === 'publish-form' && article
        ? await Promise.all([window.moliu.layouts.list(article.id), window.moliu.layouts.themes().catch(() => [])])
        : [[], []]
      const choices = items.filter(layout => layout.platform === 'wechat' && layout.articleVersionId === article?.currentVersionId)
        .map(layout => ({ id: layout.id, title: `${layoutIdentityLabel(layout, themes)} · 正文 V${article?.versionCount} · ${formatTimedDate(layout.createdAt)} · ${layout.title}` }))
      setLayouts(choices)
      setDraft(current => ({ ...current, articleId, articleVersionId: article?.currentVersionId ?? '', layoutId: choices.some(item => item.id === previousLayoutId) ? previousLayoutId : '' }))
    } catch (reason) { setError(errorMessage(reason)) }
    finally { setBusy(false) }
  }

  async function persist(value: PendingImportDraft): Promise<void> {
    await api.savePending(stage, value)
    setSaved(entries => [value, ...entries.filter(item => item.id !== value.id)])
    setSelectedIndex(0)
    setDraft(value)
  }

  async function saveAndClose(): Promise<void> {
    setBusy(true)
    setError('')
    try {
      await persist(draft)
      setOpen(false)
      setNotice('材料已暂存，可从本页继续办理。')
    } catch (reason) { setError(errorMessage(reason)) }
    finally { setBusy(false) }
  }

  async function complete(): Promise<void> {
    setBusy(true)
    setError('')
    try {
      if (!draft.material.trim()) throw new Error('请先填写本环节的材料')
      if (stage === 'publish-form' && !draft.layoutId) throw new Error('请选择已有文章和公众号排版稿，也可以先暂存发布字段。')
      const material = await api.preview({ kind: stage, format: 'json', content: draft.material })
      if (material.errors.length || material.items.length !== 1) throw new Error(material.errors.join('；') || '每次办理一份材料')
      const body = draft.body.trim()
      if (!draft.articleId && !body) throw new Error('请选择已有文章或补充正文。也可以先暂存材料。')
      await persist(draft)
      const replacePublishFields = stage === 'publish-form'
        ? await confirmPublishImport(draft.articleId, material.items[0]?.fields, {}, confirm) : undefined
      const result = await api.completePending({ stage, draft, body, materialToken: material.token, replacePublishFields })
      setSaved(entries => entries.filter(item => item.id !== draft.id))
      setSelectedIndex(0)
      setOpen(false)
      setNotice('材料已办理，可在当前环节继续使用。')
      onCompleted({ ...result, articleVersionId: draft.articleVersionId })
    } catch (reason) { setError(errorMessage(reason)) }
    finally { setBusy(false) }
  }

  return <>
    {saved.length > 1 && <select aria-label="选择待办" value={selectedIndex} onChange={event => setSelectedIndex(Number(event.target.value))}>
      {saved.map((item, index) => <option key={item.id ?? 'legacy'} value={index}>{item.name || '未命名材料'}</option>)}
    </select>}
    {saved.length > 0 && <button className="button secondary" onClick={() => {
      const entry = saved[selectedIndex] ?? saved[0]
      setDraft(entry)
      setLayouts([])
      setError('')
      setOpen(true)
      if (stage === 'publish-form' && entry.articleId) void chooseArticle(entry.articleId, entry.layoutId)
    }}>
      继续办理暂存材料
    </button>}
    <button className="button secondary" onClick={() => { setDraft({ ...EMPTY, id: crypto.randomUUID() }); setLayouts([]); setError(''); setOpen(true) }}>
      补件或暂存材料
    </button>
    {notice && <span role="status">{notice}</span>}
    {!open && error && <p role="alert">{error}</p>}
    <ModalBase open={open} onClose={() => { if (!busy) setOpen(false) }} titleId={`pending-${stage}`} className="pending-import-dialog" scrollBody>
      <header>
        <h2 id={`pending-${stage}`}>本页补件</h2>
        <button className="icon-button" aria-label="关闭本页补件" disabled={busy} onClick={() => setOpen(false)}><X size={20} /></button>
      </header>
      <section>
        <label className="field">待办名称
          <input value={draft.name ?? ''} maxLength={120} disabled={busy} onChange={event => setDraft({ ...draft, name: event.target.value })} />
        </label>
        <fieldset className="field" disabled={busy}>
          <legend>{stage === 'publish-form' ? '选择已有文章' : '选择已有文章，或用正文建立新文章'}</legend>
          <ArticlePicker value={draft.articleId} onChange={id => void chooseArticle(id)} disabled={busy} />
          {draft.articleId && <button className="button ghost" onClick={() => void chooseArticle('')}>清除所选文章</button>}
          {stage !== 'publish-form' && !draft.articleId && <label className="field">正文 Markdown
            <textarea value={draft.body} rows={4} maxLength={1_000_000} onChange={event => setDraft({ ...draft, body: event.target.value })} />
          </label>}
        </fieldset>
        {stage === 'publish-form' && <>
          {draft.articleId && !busy && !layouts.length && <p role="status">当前版本还没有公众号排版稿，请先到文章排版页生成，或先暂存发布字段。</p>}
          {layouts.length > 0 && <label className="field">已有排版稿
            <select disabled={busy} value={draft.layoutId} onChange={event => setDraft({ ...draft, layoutId: event.target.value })}>
              <option value="">请选择公众号排版稿</option>
              {layouts.map(layout => <option key={layout.id} value={layout.id}>{layout.title}</option>)}
            </select>
          </label>}
        </>}
        <label className="field">{LABELS[stage]}
          <textarea disabled={busy} value={draft.material} rows={6} maxLength={1_000_000} placeholder={EXAMPLES[stage]} onChange={event => setDraft({ ...draft, material: event.target.value })} />
        </label>
        {error && <p role="alert">{error}</p>}
      </section>
      <footer className="modal-actions">
        <button className="button ghost" disabled={busy} onClick={() => setOpen(false)}>取消</button>
        <button className="button secondary" disabled={busy} onClick={() => void saveAndClose()}>暂存材料</button>
        <button className="button primary" disabled={busy} onClick={() => void complete()}>{APPLY_LABELS[stage]}</button>
      </footer>
    </ModalBase>
    {ConfirmPortal}
  </>
}

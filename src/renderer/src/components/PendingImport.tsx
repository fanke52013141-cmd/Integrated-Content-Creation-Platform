import { useEffect, useState } from 'react'
import type { PendingImportDraft, PendingImportStage } from '../../../shared/contracts'
import { errorMessage } from '../lib'
import { ArticlePicker } from './ArticlePicker'
import { ModalBase } from './ModalBase'
import { useConfirm } from './useConfirm'
import { confirmPublishImport } from './publish-import-conflicts'

const EMPTY: PendingImportDraft = { body: '', material: '', layout: '', articleId: '', articleVersionId: '', layoutId: '' }
const LABELS: Record<PendingImportStage, string> = {
  review: '评审意见 JSON',
  'visual-plan': '配图方案 JSON',
  layout: '成品排版 HTML',
  'publish-form': '发布字段 JSON'
}
const EXAMPLES: Record<PendingImportStage, string> = {
  review: '{"problems":[{"position":"第一段","issue":"补充来源","severity":"medium"}]}',
  'visual-plan': '{"cover":{"prompt":"封面画面描述"},"inlineImages":[]}',
  layout: '<title>标题</title><p>正文</p>',
  'publish-form': '{"publishTitle":"发布标题","digest":"摘要"}'
}

export function PendingImport({ stage, onCompleted }: {
  stage: PendingImportStage
  onCompleted(result: { articleId: string; layoutId: string; materialId: string }): void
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

  async function chooseArticle(articleId: string): Promise<void> {
    setBusy(true)
    setError('')
    try {
      const article = articleId ? await window.moliu.articles.get(articleId) : null
      const choices = stage === 'publish-form' && article
        ? (await window.moliu.layouts.list(article.id)).filter(layout => layout.platform === 'wechat' && layout.articleVersionId === article.currentVersionId)
        : []
      setLayouts(choices)
      setDraft(current => ({ ...current, articleId, articleVersionId: article?.currentVersionId ?? '', layoutId: '' }))
    } catch (reason) { setError(errorMessage(reason)) }
    finally { setBusy(false) }
  }

  async function persist(value: PendingImportDraft): Promise<void> {
    await api.savePending(stage, value)
    setSaved(entries => [value, ...entries.filter(item => item.id !== value.id)])
    setSelectedIndex(0)
    setDraft(value)
  }

  async function pickLayout(): Promise<void> {
    setBusy(true)
    setError('')
    try {
      const file = await api.pickFile({ kind: 'layout' })
      if (!file) return
      const preview = await api.preview({ kind: 'layout', filePath: file.path })
      const layout = preview.items[0]?.layout
      if (!layout || preview.errors.length) throw new Error(preview.errors.join('；') || '没有可用的排版内容')
      const html = `<title>${layout.title.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</title>${layout.html}`
      setDraft(current => stage === 'layout'
        ? { ...current, material: html, layoutId: '' }
        : { ...current, layout: html, layoutId: '' })
    } catch (reason) { setError(errorMessage(reason)) }
    finally { setBusy(false) }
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
      const html = stage === 'layout' ? draft.material : draft.layout
      const layoutPreview = html.trim() && !draft.layoutId && (stage === 'layout' || stage === 'publish-form')
        ? await api.preview({ kind: 'layout', format: 'html', content: html })
        : null
      const material = stage !== 'layout' && draft.material.trim()
        ? await api.preview({ kind: stage, format: 'json', content: draft.material })
        : null
      for (const preview of [layoutPreview, material]) {
        if (preview && (preview.errors.length || preview.items.length !== 1)) {
          throw new Error(preview.errors.join('；') || '每次办理一份材料')
        }
      }
      if (!material && !layoutPreview && !draft.layoutId) throw new Error('请先填写本环节的材料')
      if (stage === 'publish-form' && !layoutPreview && !draft.layoutId) throw new Error('请选择已有排版稿或粘贴成品 HTML。也可以先暂存发布字段。')
      const importedLayout = layoutPreview?.items[0]?.layout
      const body = draft.body.trim() || (importedLayout?.plainText ? `# ${importedLayout.title}\n\n${importedLayout.plainText}` : '')
      if (!draft.articleId && !body) throw new Error('请选择已有文章或补充正文。也可以先暂存材料。')
      await persist(draft)
      const replacePublishFields = stage === 'publish-form'
        ? await confirmPublishImport(draft.articleId, material?.items[0]?.fields, {}, confirm) : undefined
      const result = await api.completePending({ stage, draft, body, layoutToken: layoutPreview?.token, materialToken: material?.token, replacePublishFields })
      setSaved(entries => entries.filter(item => item.id !== draft.id))
      setSelectedIndex(0)
      setOpen(false)
      setNotice('材料已办理，可在当前环节继续使用。')
      onCompleted(result)
    } catch (reason) { setError(errorMessage(reason)) }
    finally { setBusy(false) }
  }

  return <>
    {saved.length > 1 && <select aria-label="选择待办" value={selectedIndex} onChange={event => setSelectedIndex(Number(event.target.value))}>
      {saved.map((item, index) => <option key={item.id ?? 'legacy'} value={index}>{item.name || '未命名材料'}</option>)}
    </select>}
    {saved.length > 0 && <button className="button secondary" onClick={() => { setDraft(saved[selectedIndex] ?? saved[0]); setLayouts([]); setError(''); setOpen(true) }}>
      继续办理暂存材料
    </button>}
    <button className="button secondary" onClick={() => { setDraft({ ...EMPTY, id: crypto.randomUUID() }); setLayouts([]); setError(''); setOpen(true) }}>
      补件或暂存材料
    </button>
    {notice && <span role="status">{notice}</span>}
    {!open && error && <p role="alert">{error}</p>}
    <ModalBase open={open} onClose={() => { if (!busy) setOpen(false) }} titleId={`pending-${stage}`} scrollBody>
      <header><h2 id={`pending-${stage}`}>本页补件</h2></header>
      <section>
        <label className="field">待办名称
          <input value={draft.name ?? ''} maxLength={120} disabled={busy} onChange={event => setDraft({ ...draft, name: event.target.value })} />
        </label>
        <fieldset disabled={busy}>
          <legend>选择已有文章，或用正文建立新文章</legend>
          <ArticlePicker value={draft.articleId} onChange={id => void chooseArticle(id)} disabled={busy} />
          {draft.articleId && <button className="button ghost" onClick={() => void chooseArticle('')}>清除所选文章</button>}
          {!draft.articleId && <label className="field">正文 Markdown
            <textarea value={draft.body} rows={4} maxLength={1_000_000} onChange={event => setDraft({ ...draft, body: event.target.value })} />
          </label>}
        </fieldset>
        {(stage === 'layout' || stage === 'publish-form') && <button className="button secondary" disabled={busy} onClick={() => void pickLayout()}>选择排版文件</button>}
        {stage === 'publish-form' && <>
          {layouts.length > 0 && <label className="field">已有排版稿
            <select disabled={busy} value={draft.layoutId} onChange={event => setDraft({ ...draft, layoutId: event.target.value })}>
              <option value="">使用下方成品 HTML</option>
              {layouts.map(layout => <option key={layout.id} value={layout.id}>{layout.title}</option>)}
            </select>
          </label>}
          {!draft.layoutId && <label className="field">成品排版 HTML
            <textarea disabled={busy} value={draft.layout} rows={4} maxLength={1_000_000} onChange={event => setDraft({ ...draft, layout: event.target.value })} />
          </label>}
        </>}
        <label className="field">{LABELS[stage]}
          <textarea disabled={busy} value={draft.material} rows={6} maxLength={1_000_000} placeholder={EXAMPLES[stage]} onChange={event => setDraft({ ...draft, material: event.target.value })} />
        </label>
        {error && <p role="alert">{error}</p>}
      </section>
      <footer>
        <button className="button ghost" disabled={busy} onClick={() => setOpen(false)}>关闭</button>
        <button className="button secondary" disabled={busy} onClick={() => void saveAndClose()}>保存暂存</button>
        <button className="button primary" disabled={busy} onClick={() => void complete()}>办理并应用</button>
      </footer>
    </ModalBase>
    {ConfirmPortal}
  </>
}

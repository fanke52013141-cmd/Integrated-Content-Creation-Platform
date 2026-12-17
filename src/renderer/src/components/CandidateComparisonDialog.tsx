import { useEffect, useMemo, useRef, useState } from 'react'
import { X } from 'lucide-react'
import type { Article } from '../../../shared/contracts'
import { candidateBaselineIssue } from '../../../shared/review-revision'
import { diffLines } from '../../../shared/text-diff'
import { useWorkDraft } from '../hooks/useWorkDraft'
import { errorMessage } from '../lib'
import { ModalBase } from './ModalBase'
import type { ToastState } from './Toast'

export interface CandidatePair { original: Article; candidate: Article }

export async function readCandidatePair(articleId: string, candidateId: string): Promise<CandidatePair> {
  const [original, candidate] = await Promise.all([
    window.moliu.articles.get(articleId), window.moliu.articles.get(candidateId)
  ])
  if (!original || !candidate) throw new Error('原文章或备选稿已删除')
  return { original, candidate }
}

/**
 * Both entry points use the same comparison and compare-and-swap. The editor uses
 * the normal durable working draft, never writes the source, and always returns
 * to a saved diff before allowing adoption.
 */
export function CandidateComparisonDialog({ pair, onClose, onAdopted, onRetry, openArticle, showToast }: {
  pair: CandidatePair
  onClose(): void
  onAdopted(saved: Article): void
  onRetry?(): void
  openArticle(id: string): void
  showToast(toast: ToastState): void
}): React.JSX.Element {
  const [{ original, candidate }, setPair] = useState(pair)
  const source = useWorkDraft(original.id, original.rawMarkdown, original.currentVersionId)
  const copy = useWorkDraft(candidate.id, candidate.rawMarkdown, candidate.currentVersionId)
  const [view, setView] = useState<'diff' | 'full' | 'edit'>('diff')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const diff = useRef<HTMLDivElement>(null)
  const blocking = candidateBaselineIssue(original, candidate)
  const ready = !busy && source.status === 'saved' && copy.status === 'saved'
  const rows = useMemo(() => diffLines(original.rawMarkdown, candidate.rawMarkdown), [original.rawMarkdown, candidate.rawMarkdown])
  const added = rows.filter(row => row.kind === 'added').length
  const removed = rows.filter(row => row.kind === 'removed').length
  const unchanged = !added && !removed
  useEffect(() => {
    if (view !== 'diff') return
    const first = diff.current?.querySelector<HTMLElement>('.added, .removed')
    if (first && diff.current) {
      const pane = diff.current
      pane.scrollTop = first.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop - 64
    }
  }, [rows, view])

  async function perform(action: () => Promise<void>): Promise<void> {
    if (busy) return
    setBusy(true)
    setError('')
    try { await action() } catch (reason) { setError(errorMessage(reason)) }
    finally { setBusy(false) }
  }
  async function compareAgain(): Promise<void> {
    // Never replace locally pending text in order to fetch a newer snapshot.
    await Promise.all([source.flush(), copy.flush()])
    const latest = await readCandidatePair(original.id, candidate.id)
    await Promise.all([source.markSaved(), copy.markSaved()])
    setPair(latest)
    setView('diff')
  }
  async function saveCandidate(): Promise<void> {
    const draft = await copy.flush()
    if (!draft || draft.content !== copy.draft || draft.baseVersionId !== candidate.currentVersionId) {
      throw new Error('备选稿已变化，请重新比较；本地修改已保留')
    }
    const saved = await window.moliu.articles.commitDraft(candidate.id, draft.revision)
    await copy.markSaved({ currentVersionId: saved.currentVersionId, consumedContent: draft.content })
    setPair({ original, candidate: saved })
    setView('diff')
    await compareAgain()
  }
  async function adopt(): Promise<void> {
    if (!ready || source.dirty || copy.dirty || blocking || unchanged || view !== 'diff') return
    await Promise.all([source.flush(), copy.flush()])
    const saved = await window.moliu.articles.adoptCandidate({
      articleId: original.id, candidateId: candidate.id,
      expectedVersionId: original.currentVersionId, expectedCandidateVersionId: candidate.currentVersionId
    })
    // The save itself is already committed; a cache refresh failure is not an adoption failure.
    await source.markSaved({ currentVersionId: saved.currentVersionId, consumedContent: original.rawMarkdown, rebase: false })
      .catch(() => showToast({ type: 'warning', message: '已采纳，请重新打开原文章核对最新版本' }))
    onAdopted(saved)
  }
  const close = (): void => {
    if (busy) return
    if (copy.status === 'error') {
      showToast({ type: 'warning', message: '备选稿暂存失败，请勿退出应用。重新打开对比可以继续编辑。' })
    }
    if (copy.status === 'saving') { void perform(async () => { await copy.flush(); onClose() }); return }
    onClose()
  }
  return (
    <ModalBase open onClose={close} titleId="candidate-compare-title" scrollBody className="version-diff-dialog candidate-comparison">
      <header>
        <h2 id="candidate-compare-title">原文章与备选稿对比</h2>
        <button className="icon-button" aria-label="关闭对比" disabled={busy} onClick={close}><X size={18} /></button>
      </header>
      <div className="candidate-view">
        <strong>原文 V{original.versionCount} → 备选稿 V{candidate.versionCount}</strong>
        <span className="micro-copy">{unchanged ? '正文没有改动' : `新增 ${added} 行，删除 ${removed} 行`}</span>
        <div role="group" aria-label="查看方式">
          <button className="button compact secondary" aria-pressed={view === 'diff'} disabled={busy} onClick={() => setView('diff')}>逐行差异</button>
          <button className="button compact secondary" aria-pressed={view === 'full'} disabled={busy} onClick={() => setView('full')}>左右对照</button>
          <button className="button compact secondary" aria-pressed={view === 'edit'} disabled={busy || copy.status === 'loading'} onClick={() => setView('edit')}>编辑备选稿</button>
        </div>
      </div>
      {blocking && <p role="alert" className="inline-alert">{blocking}</p>}
      {source.dirty && <p role="alert" className="inline-alert">原文有未保存修改，请先回原文保存。</p>}
      {copy.dirty && <p role="status" className="inline-alert">{copy.conflict ? '备选稿已变更，本地暂存基于旧版。请打开备选稿核对或另存。' : '备选稿有本地修改，保存后再对比采纳。'}
        {view !== 'edit' && <button className="text-button" onClick={() => setView('edit')}>查看暂存</button>}
      </p>}
      {(error || source.error || copy.error) && <p role="alert" className="inline-alert">{error || source.error || copy.error}</p>}
      {view === 'diff' ? (
        <div className="article-diff" ref={diff} role="region" aria-label="逐行差异" tabIndex={0}>
          {rows.map((row, index) => <span key={index} className={`article-diff-row ${row.kind}`}>
            <em>{row.kind === 'added' ? '+' : row.kind === 'removed' ? '−' : ' '}</em>{row.text || '\u00a0'}
          </span>)}
        </div>
      ) : (
        <div className="version-comparison">
          <section><h3>原文章 · 第 {original.versionCount} 版</h3><pre>{original.rawMarkdown}</pre></section>
          <section><h3>备选稿{view === 'edit' ? ' · 编辑中' : ` · 第 ${candidate.versionCount} 版`}</h3>
            {view === 'edit' ? <textarea aria-label="备选稿正文" name="candidateMarkdown" value={copy.draft}
              disabled={busy || copy.status === 'loading'} maxLength={190000} onChange={event => copy.setDraft(event.target.value)} />
              : <pre>{candidate.rawMarkdown}</pre>}
          </section>
        </div>
      )}
      <footer>
        <button className="button ghost compact" disabled={busy} onClick={close}>暂不采纳</button>
        {onRetry && !blocking && <button className="button ghost compact" disabled={!ready || source.dirty || copy.dirty} onClick={() => { onClose(); onRetry() }}>重新生成</button>}
        <button className="button secondary compact" disabled={busy || copy.status === 'loading'} onClick={() => void perform(compareAgain)}>重新比较</button>
        {copy.conflict && <button className="button secondary compact" disabled={busy} onClick={() => { onClose(); openArticle(candidate.id) }}>打开备选稿</button>}
        {(blocking || source.dirty) && <button className="button secondary compact" disabled={!ready} onClick={() => { onClose(); openArticle(original.id) }}>回原文</button>}
        {view === 'edit' ? <button className="button primary" disabled={busy || !copy.dirty || copy.conflict || !copy.draft.trim() || copy.status === 'error'} onClick={() => void perform(saveCandidate)}>保存备选稿</button>
          : view === 'full' ? <button className="button primary" disabled={busy} onClick={() => setView('diff')}>核对差异</button>
          : <button className="button primary" disabled={!ready || Boolean(error || blocking) || source.dirty || copy.dirty || unchanged}
            onClick={() => void perform(adopt)}>采纳为原文章新版本</button>}
      </footer>
    </ModalBase>
  )
}

import { useRef, useState } from 'react'
import { errorMessage } from '../lib'

const PAGE_SIZE = 10_000

export function MaterialDocument({ materialId }: { materialId: string }): React.JSX.Element {
  const [document, setDocument] = useState<{ versionId: string; content: string } | null>()
  const [offset, setOffset] = useState(0)
  const [query, setQuery] = useState('')
  const [loadError, setLoadError] = useState('')
  const [notFound, setNotFound] = useState(false)
  const [matched, setMatched] = useState(false)
  const reading = useRef(false)
  const preview = useRef<HTMLPreElement>(null)

  async function load(): Promise<void> {
    if (document !== undefined || reading.current) return
    reading.current = true
    setLoadError('')
    try { setDocument(await window.moliu.materials.document(materialId)) }
    catch (reason) { setLoadError(errorMessage(reason)) }
    finally { reading.current = false }
  }

  function moveTo(position: number, isMatch = false): void {
    setOffset(position)
    setMatched(isMatch)
    setNotFound(false)
    preview.current?.scrollTo(0, 0)
  }

  function findNext(): void {
    if (!query.trim() || !document) return
    const position = document.content.indexOf(query, offset + (matched ? 1 : 0))
    const next = position < 0 ? document.content.indexOf(query) : position
    if (next === -1) {
      // 检索未命中不是读取失败：不重置原文、位置和输入框。
      setNotFound(true)
      return
    }
    moveTo(next, true)
  }

  return <details className="material-document" onToggle={event => { if (event.currentTarget.open) void load() }}>
    <summary>查看完整提取文本 / 搜索原文</summary>
    {loadError ? <div role="alert">{loadError} <button type="button" className="button secondary compact" onClick={() => void load()}>重新读取</button></div>
      : document === undefined ? <p>正在读取…</p>
      : !document ? <p>旧素材只有已保存的摘录。若曾被截断，请重新上传原文件以补齐全文。</p>
      : <>
        <p className="micro-copy tabular">共 {document.content.length} 字符 · 位置 {offset}–{Math.min(offset + PAGE_SIZE, document.content.length)} · 版本 {document.versionId.slice(0, 12)}。保存的是提取文本，未保留文件原件。</p>
        <form className="material-document-search" onSubmit={event => { event.preventDefault(); findNext() }}>
          <label className="field">
            <input type="search" aria-label="搜索素材原文" value={query} onChange={event => { setQuery(event.target.value); setNotFound(false); setMatched(false) }} placeholder="检索原文中的词句" />
          </label>
          <button className="button secondary compact" type="submit" disabled={!query.trim()}>查找下一处</button>
          {notFound && <span role="status">全文未找到该词句，请换个词重试。</span>}
        </form>
        <pre ref={preview} tabIndex={0}>{matched && <mark>{query.slice(0, PAGE_SIZE)}</mark>}{document.content.slice(offset + (matched ? query.length : 0), offset + PAGE_SIZE)}</pre>
        {(offset > 0 || document.content.length > PAGE_SIZE) && <div className="material-document-pager">
          <button className="button secondary compact" disabled={!offset} onClick={() => moveTo(Math.max(0, offset - PAGE_SIZE))}>上一段</button>
          <button className="button secondary compact" disabled={offset + PAGE_SIZE >= document.content.length} onClick={() => moveTo(offset + PAGE_SIZE)}>下一段</button>
        </div>}
      </>}
  </details>
}

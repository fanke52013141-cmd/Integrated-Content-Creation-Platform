import { useRef, useState } from 'react'
import { ChevronDown, ChevronUp, ImagePlus, Plus, Trash2 } from 'lucide-react'
import { CARD_IMPORT_IMAGE_MAX_BYTES, CARD_IMPORT_TOTAL_MAX_BYTES, type CardPage, type CardPageType } from '../../../../shared/publish-cards'
import { renderPublishCardDocument } from '../../../../shared/publish-card-template'
import './card-editor.css'

export interface CardEditorProps {
  pages: CardPage[]
  onChange(pages: CardPage[]): void
  disabled?: boolean
}

const pageTypes: Array<{ value: CardPageType; label: string }> = [
  { value: 'cover', label: '封面' },
  { value: 'point', label: '结论' },
  { value: 'steps', label: '步骤' },
  { value: 'screenshot', label: '截图说明' },
  { value: 'image', label: '成品图片' }
]

function createPage(type: CardPageType = 'point'): CardPage {
  return { id: crypto.randomUUID(), type, title: type === 'cover' ? '一句话说明这篇笔记' : '', text: '' }
}

function pageTypeLabel(type: CardPageType): string {
  return pageTypes.find(option => option.value === type)?.label ?? '内容卡'
}

export async function assertReadableImage(file: File): Promise<void> {
  const bytes = new Uint8Array(await file.slice(0, 8).arrayBuffer())
  const png = [137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte)
  const jpg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
  if ((!png || file.type !== 'image/png') && (!jpg || file.type !== 'image/jpeg')) throw new Error('图片实际格式必须是 PNG 或 JPEG')
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
  } catch {
    throw new Error('图片已损坏或无法解码')
  } finally { URL.revokeObjectURL(url) }
}

function readImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.addEventListener('load', () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('图片读取失败')), { once: true })
    reader.addEventListener('error', () => reject(new Error('图片读取失败')), { once: true })
    reader.readAsDataURL(file)
  })
}

export function CardPreview({ page }: { page: CardPage }): React.JSX.Element {
  return <article className="publish-card-preview">
    {page.type === 'image' && page.image && !page.title.trim() && !page.text.trim()
      ? <img src={page.image} alt="成品图片" style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
      : <iframe title={page.title || pageTypeLabel(page.type)} sandbox="" srcDoc={renderPublishCardDocument(page)} />}
  </article>
}

export function CardEditor({ pages, onChange, disabled = false }: CardEditorProps): React.JSX.Element {
  const fileInput = useRef<HTMLInputElement>(null)
  const [targetId, setTargetId] = useState('')
  const [error, setError] = useState('')

  function updatePage(id: string, patch: Partial<CardPage>): void {
    onChange(pages.map(page => page.id === id ? { ...page, ...patch } : page))
  }

  function movePage(index: number, offset: -1 | 1): void {
    const target = index + offset
    if (target < 0 || target >= pages.length) return
    const next = [...pages]
    ;[next[index], next[target]] = [next[target], next[index]]
    onChange(next)
  }

  async function importImage(event: React.ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || !targetId) return
    setError('')
    try {
      if (!['image/png', 'image/jpeg'].includes(file.type)) throw new Error('仅支持 PNG 或 JPG 图片')
      if (file.size > CARD_IMPORT_IMAGE_MAX_BYTES) throw new Error('图片超过 10MB，请压缩后再导入')
      const existingBytes = pages.filter(page => page.id !== targetId).reduce((total, page) => total + Math.ceil((page.image?.split(',')[1]?.length ?? 0) * 3 / 4), 0)
      if (existingBytes + file.size > CARD_IMPORT_TOTAL_MAX_BYTES) throw new Error('整组图片超过 32MB，请分批制作')
      await assertReadableImage(file)
      updatePage(targetId, { image: await readImage(file) })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '图片导入失败')
    } finally {
      setTargetId('')
    }
  }

  return <section className="publish-card-editor" aria-label="图文卡片编辑">
    <header className="publish-card-editor-head">
      <div><h3>图文卡片</h3><p>调整每页内容和顺序。外部成品图可以直接作为一页保留。</p></div>
      <button className="button secondary compact" disabled={disabled || pages.length >= 20} onClick={() => onChange([...pages, createPage()])}><Plus size={16} />添加内容卡</button>
    </header>
    <input ref={fileInput} hidden type="file" accept="image/png,image/jpeg" onChange={event => { void importImage(event) }} />
    {pages.length ? <div className="publish-card-editor-grid">
      <ol className="publish-card-page-list">
        {pages.map((page, index) => <li key={page.id} className="publish-card-page-row">
          <div className="publish-card-page-number">{index + 1}</div>
          <div className="publish-card-page-fields">
            <label className="field"><span>卡片类型</span><select value={page.type} disabled={disabled} onChange={event => updatePage(page.id, { type: event.target.value as CardPageType })}>{pageTypes.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
            <label className="field"><span>标题</span><input value={page.title} maxLength={60} disabled={disabled} placeholder="这一页想让读者记住什么？" onChange={event => updatePage(page.id, { title: event.target.value })} /></label>
            <label className="field publish-card-page-text"><span>正文</span><textarea rows={3} value={page.text} maxLength={Math.max(360, page.text.length)} disabled={disabled} placeholder="补充一句解释、步骤或例子" onChange={event => updatePage(page.id, { text: event.target.value })} /></label>
            <div className="publish-card-page-actions">
              <button className="button ghost compact" disabled={disabled} onClick={() => { setTargetId(page.id); fileInput.current?.click() }}><ImagePlus size={16} />{page.image ? '更换图片' : '添加图片'}</button>
              {page.image && <button className="button ghost compact" disabled={disabled} onClick={() => updatePage(page.id, { image: undefined })}>移除图片</button>}
              <span />
              <button className="icon-button" aria-label="上移卡片" title="上移" disabled={disabled || index === 0} onClick={() => movePage(index, -1)}><ChevronUp size={16} /></button>
              <button className="icon-button" aria-label="下移卡片" title="下移" disabled={disabled || index === pages.length - 1} onClick={() => movePage(index, 1)}><ChevronDown size={16} /></button>
              <button className="icon-button danger" aria-label="删除卡片" title="删除" disabled={disabled} onClick={() => onChange(pages.filter(current => current.id !== page.id))}><Trash2 size={16} /></button>
            </div>
          </div>
          <CardPreview page={page} />
        </li>)}
      </ol>
    </div> : <div className="publish-card-empty"><p>还没有卡片。可以手动添加，或从外部导入编号图片。</p><button className="button secondary compact" disabled={disabled} onClick={() => onChange([createPage('cover')])}><Plus size={16} />添加封面卡</button></div>}
    {error && <p className="inline-alert" role="alert">{error}</p>}
  </section>
}

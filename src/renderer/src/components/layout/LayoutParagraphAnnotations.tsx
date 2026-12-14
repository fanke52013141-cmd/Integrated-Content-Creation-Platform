import { useMemo, useState } from 'react'
import type { LayoutParagraphAnnotation } from '../../../../shared/contracts'
import { layoutParagraphs } from '../../../../shared/layout-annotations'
import { Select } from '../Select'

const kindOptions = [
  { value: 'lead', label: '引言' },
  { value: 'key', label: '重点' },
  { value: 'ok', label: '结论' }
] as const

function shorten(text: string): string {
  const singleLine = text.replace(/\s+/g, ' ').trim()
  return singleLine.length > 80 ? `${singleLine.slice(0, 80)}…` : singleLine
}

export function LayoutParagraphAnnotations({ markdown, value, onChange, disabled }: {
  markdown: string
  value: LayoutParagraphAnnotation[]
  onChange(items: LayoutParagraphAnnotation[]): void
  disabled?: boolean
}): React.JSX.Element {
  const paragraphs = useMemo(() => layoutParagraphs(markdown), [markdown])
  const [paragraph, setParagraph] = useState('')
  const [kind, setKind] = useState<LayoutParagraphAnnotation['kind']>('lead')
  const [undo, setUndo] = useState<LayoutParagraphAnnotation[] | null>(null)
  const selected = paragraphs.find(entry => String(entry.startLine) === paragraph)
  const existing = value.some(item => item.startLine === selected?.startLine)

  function change(items: LayoutParagraphAnnotation[]): void {
    setUndo(value)
    onChange(items)
  }

  return <>
    <p className="micro-copy">标注应用到生成的排版稿。</p>
    {paragraphs.length === 0 ? <p className="micro-copy">当前文章没有可标注的普通正文段落。</p> : (
      <div className="layout-style-actions">
        <Select detailed="stacked" ariaLabel="选择正文段落" value={paragraph} onChange={setParagraph} disabled={disabled} searchable={true}
          placeholder="选择正文段落" options={paragraphs.map((entry, index) => ({ value: String(entry.startLine), label: `${index + 1}. ${shorten(entry.text)}` }))} />
        <Select ariaLabel="排版组件" value={kind} onChange={next => setKind(next as LayoutParagraphAnnotation['kind'])}
          disabled={disabled} options={[...kindOptions]} />
        <button type="button" className="button secondary compact" disabled={disabled || !selected || (value.length >= 50 && !existing)}
          onClick={() => {
            if (selected) change([...value.filter(item => item.startLine !== selected.startLine), { startLine: selected.startLine, kind }].sort((a, b) => a.startLine - b.startLine))
          }}>{existing ? '更新标注' : '添加标注'}</button>
      </div>
    )}
    {value.length > 0 && <ol>
      {value.map(item => (
        <li key={item.startLine}>
          <span>{kindOptions.find(option => option.value === item.kind)?.label} · {shorten(paragraphs.find(entry => entry.startLine === item.startLine)?.text ?? '')}</span>
          <button type="button" className="button ghost compact" aria-label={`移除第 ${paragraphs.findIndex(entry => entry.startLine === item.startLine) + 1} 段标注`} disabled={disabled}
            onClick={() => change(value.filter(entry => entry.startLine !== item.startLine))}>移除</button>
        </li>
      ))}
    </ol>}
    {undo && <button type="button" className="button ghost compact" disabled={disabled} onClick={() => { onChange(undo); setUndo(null) }}>撤销上次标注修改</button>}
  </>
}

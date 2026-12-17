import { useMemo, useState } from 'react'
import type { LayoutParagraphAnnotation, LayoutPlan } from '../../../../shared/contracts'
import { ANNOTATION_LABELS, ANNOTATION_OPTIONS, editLayoutAnnotations, layoutParagraphs } from '../../../../shared/layout-annotations'
import { Select } from '../Select'

type Annotations = NonNullable<LayoutPlan['annotations']>

export function LayoutParagraphAnnotations({ markdown, value, onChange, disabled }: {
  markdown: string
  value: Annotations
  onChange(next: Annotations): void
  disabled?: boolean
}): React.JSX.Element {
  const paragraphs = useMemo(() => layoutParagraphs(markdown), [markdown])
  const [paragraph, setParagraph] = useState('')
  const [kind, setKind] = useState<LayoutParagraphAnnotation['kind']>('lead')
  const [undo, setUndo] = useState<Annotations | null>(null)
  const selected = paragraphs.find(entry => String(entry.startLine) === paragraph)
  const existing = value.items.find(item => item.startLine === selected?.startLine)

  function choose(line: string): void {
    setParagraph(line)
    const current = value.items.find(item => String(item.startLine) === line)
    if (current) setKind(current.kind)
  }

  function change(items: LayoutParagraphAnnotation[]): void {
    // 撤销时同时还原用户拒绝的行；撤销一次新增不等于「以后忽略该段」。
    setUndo(value)
    onChange(editLayoutAnnotations(value, items))
  }

  return <>
    {paragraphs.length === 0 ? <p className="micro-copy">当前文章没有可标注的普通正文段落。</p> : (
      <div className="annotation-form">
        <Select detailed="stacked" ariaLabel="选择正文段落" value={paragraph} onChange={choose} disabled={disabled} searchable
          placeholder="选择正文段落" options={paragraphs.map((entry, index) => ({
            value: String(entry.startLine), label: `${index + 1}. ${entry.displayText.length > 80 ? entry.displayText.slice(0, 80) + '…' : entry.displayText}`
          }))} />
        <Select ariaLabel="标注类型" value={kind} onChange={next => setKind(next as LayoutParagraphAnnotation['kind'])}
          disabled={disabled} options={ANNOTATION_OPTIONS} />
        <button type="button" className="button secondary compact"
          disabled={disabled || !selected || existing?.kind === kind || (value.items.length >= 50 && !existing)}
          onClick={() => {
            if (!selected) return
            const next = { ...existing, startLine: selected.startLine, kind }
            change([...value.items.filter(item => item.startLine !== next.startLine), next].sort((a, b) => a.startLine - b.startLine))
          }}>{existing ? '更新标注' : '添加标注'}</button>
      </div>
    )}
    {value.items.length > 0 && <ol className="annotation-picks">
      {value.items.map(item => {
        const index = paragraphs.findIndex(entry => entry.startLine === item.startLine)
        const text = paragraphs[index]?.displayText ?? ''
        const name = `第 ${index + 1} 段`
        return <li key={item.startLine}>
          <button type="button" className="annotation-pick" title={text} disabled={disabled} aria-label={`调整${name}标注`}
            aria-pressed={item === existing} onClick={() => choose(String(item.startLine))}>
            <strong>{index + 1}. {ANNOTATION_LABELS[item.kind]}</strong>
            <span>{text}</span>
          </button>
          <button type="button" className="button ghost compact" aria-label={`移除${name}标注`} disabled={disabled}
            onClick={() => change(value.items.filter(entry => entry.startLine !== item.startLine))}>移除</button>
        </li>
      })}
    </ol>}
    {undo && <button type="button" className="button ghost compact" disabled={disabled} onClick={() => {
      const restored = undo.items.find(item => String(item.startLine) === paragraph)
      if (restored) setKind(restored.kind)
      onChange(undo)
      setUndo(null)
    }}>撤销上次标注修改</button>}
  </>
}

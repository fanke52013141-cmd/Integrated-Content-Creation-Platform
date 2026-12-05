import { useEffect, useRef, useState, type SyntheticEvent } from 'react'
import { resolveLayoutSectionOrder } from '../../../../shared/layout-config'
import type { LayoutStyleConfig, LayoutTemplateSection } from '../../../../shared/contracts'
import { Select } from '../Select'
import { LayoutStyleFields, type LayoutStyleFieldsProps, type LayoutStyleSection } from './LayoutStyleFields'
import './template-style-editor.css'

const styleSections: ReadonlyArray<{ id: LayoutStyleSection; label: string }> = [
  { id: 'structure', label: '文章结构' },
  { id: 'reading', label: '正文' },
  { id: 'headings', label: '标题' },
  { id: 'quotation', label: '引用与卡片' },
  { id: 'media', label: '图片' },
  { id: 'color', label: '配色' }
]

const sectionNames: Record<LayoutTemplateSection, string> = {
  brandHeader: '固定开篇说明',
  title: '文章标题',
  body: '正文',
  references: '参考资料',
  brandFooter: '固定文末署名'
}

type EditorProps = Omit<LayoutStyleFieldsProps, 'section'> & {
  section: LayoutStyleSection
  onSectionChange: (section: LayoutStyleSection) => void
}

export function TemplateStyleEditor({ section, onSectionChange, ...fields }: EditorProps): React.JSX.Element {
  const order = resolveLayoutSectionOrder(fields.value.sectionOrder)

  function moveSection(index: number, offset: number): void {
    fields.onChange(current => {
      const next = [...resolveLayoutSectionOrder(current.sectionOrder)]
      const target = index + offset
      const source = next[index]
      const destination = next[target]
      if (!source || !destination) return current
      next[index] = destination
      next[target] = source
      return { ...current, sectionOrder: next }
    })
  }

  return <section className="template-style-editor" aria-label="模板样式与结构">
    <div className="layout-style-actions" role="group" aria-label="模板编辑分类">
      {styleSections.map(group => (
        <button key={group.id} type="button"
          className={`button compact ${section === group.id ? 'secondary' : 'ghost'}`}
          aria-pressed={section === group.id} onClick={() => onSectionChange(group.id)}>{group.label}</button>
      ))}
    </div>
    {section === 'structure' && fields.platform === 'wechat' && <>
      <ol className="template-section-order" aria-label="文章结构顺序">
        {order.map((part, index) => <li key={part}>
          <span>{sectionNames[part]}</span>
          <div className="layout-style-actions">
            <button type="button" className="button ghost compact" aria-label={`上移${sectionNames[part]}`}
              disabled={fields.disabled || index === 0} onClick={() => moveSection(index, -1)}>上移</button>
            <button type="button" className="button ghost compact" aria-label={`下移${sectionNames[part]}`}
              disabled={fields.disabled || index === order.length - 1} onClick={() => moveSection(index, 1)}>下移</button>
          </div>
        </li>)}
      </ol>
      <p className="micro-copy">未填写的固定首尾和没有外链的参考资料会省略。标题是否进入正文由下方开关控制。</p>
    </>}
    {section === 'quotation' && fields.platform === 'wechat' && <label className="field">
      <span>重点与结论卡样式</span>
      <Select ariaLabel="重点与结论卡样式" value={fields.value.calloutVariant ?? 'tag'} disabled={fields.disabled}
        onChange={value => fields.onChange(current => ({ ...current, calloutVariant: value as LayoutStyleConfig['calloutVariant'] }))}
        options={[
          { value: 'tag', label: '强调色标签' },
          { value: 'outline', label: '细线边框' },
          { value: 'tinted', label: '浅底色块' }
        ]} />
    </label>}
    <LayoutStyleFields {...fields} section={section} />
  </section>
}

/** Editing remains available through the category buttons even without a loaded preview. */
export function useTemplatePreviewSelection(): {
  section: LayoutStyleSection
  setSection: (section: LayoutStyleSection) => void
  onPreviewLoad: (event: SyntheticEvent<HTMLIFrameElement>) => void
} {
  const [section, setSection] = useState<LayoutStyleSection>('structure')
  const disconnect = useRef<() => void>(() => {})
  useEffect(() => () => disconnect.current(), [])

  function onPreviewLoad(event: SyntheticEvent<HTMLIFrameElement>): void {
    disconnect.current()
    const document = event.currentTarget.contentDocument
    if (!document) return

    function selectPreview(event: MouseEvent): void {
      const element = event.target as Element | null
      if (!element?.closest) return
      if (element.closest('a')) event.preventDefault()
      if (element.closest('img,figcaption')) setSection('media')
      else if (element.closest('h1')) setSection('structure')
      else if (element.closest('h2,h3,h4,h5,h6')) setSection('headings')
      else if (element.closest('blockquote')) setSection('quotation')
      else if (element.closest('p,li,td,th')) setSection('reading')
    }

    document.addEventListener('click', selectPreview)
    disconnect.current = () => document.removeEventListener('click', selectPreview)
  }

  return { section, setSection, onPreviewLoad }
}

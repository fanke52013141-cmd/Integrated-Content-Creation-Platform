import { NumberInput } from '../NumberInput'
import type { Dispatch, SetStateAction } from 'react'
import type { LayoutPlatform, LayoutStyleConfig, LayoutThemeInfo } from '../../../../shared/contracts'
import { Select } from '../Select'
import { themeControlDefaults } from '../../../../shared/layout-config'

export type LayoutStyleSection = 'reading' | 'headings' | 'quotation' | 'media' | 'color' | 'structure'

export interface LayoutStyleFieldsProps {
  value: LayoutStyleConfig
  onChange: Dispatch<SetStateAction<LayoutStyleConfig>>
  disabled?: boolean
  platform: LayoutPlatform
  themes: LayoutThemeInfo[]
  themeId: string
  /** 品牌首尾的来源提示（如「已带入账号版式 V3」），让"默认带入"对用户可见 */
  brandSourceHint?: string
  section?: LayoutStyleSection
}

export function LayoutStyleFields({ value, onChange, disabled = false, platform, themes, themeId, brandSourceHint, section }: LayoutStyleFieldsProps): React.JSX.Element {
  const inherited = themeControlDefaults(themeId)
  const shows = (group: LayoutStyleSection) => section === undefined || section === group
  return (
    <div className="layout-style-fields">
      {shows('reading') && <>
        <label className="field"><span>正文字号</span><NumberInput min={13} max={20} value={value.bodyFontSize ?? inherited.bodyFontSize} disabled={disabled} onChange={(event) => { const value = event.currentTarget.valueAsNumber; onChange((current) => ({ ...current, bodyFontSize: Number.isFinite(value) ? value : undefined })) }} /></label>
        <label className="field"><span>行高</span><NumberInput min={1.4} max={2.2} step={0.05} value={value.bodyLineHeight ?? inherited.bodyLineHeight} disabled={disabled} onChange={(event) => { const value = event.currentTarget.valueAsNumber; onChange((current) => ({ ...current, bodyLineHeight: Number.isFinite(value) ? value : undefined })) }} /></label>
        <label className="field"><span>段落间距（px）</span><NumberInput min={8} max={32} step={1} value={value.paragraphSpacing ?? inherited.paragraphSpacing} disabled={disabled} onChange={(event) => { const value = event.currentTarget.valueAsNumber; onChange((current) => ({ ...current, paragraphSpacing: Number.isFinite(value) ? value : undefined })) }} /></label>
        <label className="field"><span>正文字体</span><Select ariaLabel="正文字体" value={value.bodyFontFamily ?? 'system'} disabled={disabled} onChange={(next) => onChange((current) => ({ ...current, bodyFontFamily: next as NonNullable<LayoutStyleConfig['bodyFontFamily']> }))} options={[{value:'system',label:'系统黑体'},{value:'serif',label:'宋体风格'}]} /></label>
      </>}
      {shows('headings') && <>
        <label className="field"><span>二级标题字号</span><NumberInput min={16} max={26} value={value.heading2FontSize ?? inherited.heading2FontSize} disabled={disabled} onChange={(event) => { const value = event.currentTarget.valueAsNumber; onChange((current) => ({ ...current, heading2FontSize: Number.isFinite(value) ? value : undefined })) }} /></label>
        <label className="field"><span>三级标题字号</span><NumberInput min={14} max={22} value={value.heading3FontSize ?? inherited.heading3FontSize} disabled={disabled} onChange={(event) => { const value = event.currentTarget.valueAsNumber; onChange((current) => ({ ...current, heading3FontSize: Number.isFinite(value) ? value : undefined })) }} /></label>
        <label className="field"><span>二级标题样式</span><Select ariaLabel="二级标题样式" value={value.heading2Variant ?? ''} disabled={disabled} onChange={(next) => onChange((current) => ({ ...current, heading2Variant: next ? next as NonNullable<LayoutStyleConfig['heading2Variant']> : undefined }))} options={[{value:'',label:'跟随主题'},{value:'accent-bar',label:'品牌色边线'},{value:'underline',label:'底部分隔线'},{value:'filled',label:'浅色底纹'}]} /></label>
      </>}
      {shows('quotation') && <>
        <label className="field"><span>引用样式</span><Select ariaLabel="引用样式" value={value.quoteVariant ?? ''} disabled={disabled} onChange={(next) => onChange((current) => ({ ...current, quoteVariant: next ? next as NonNullable<LayoutStyleConfig['quoteVariant']> : undefined }))} options={[{value:'',label:'跟随主题'},{value:'bar',label:'品牌边线'},{value:'card',label:'浅底卡片'},{value:'plain',label:'简洁留白'}]} /></label>
      </>}
      {shows('media') && <>
        <label className="field"><span>图片圆角（px）</span><NumberInput min={0} max={24} value={value.imageRadius ?? inherited.imageRadius} disabled={disabled} onChange={(event) => { const value = event.currentTarget.valueAsNumber; onChange((current) => ({ ...current, imageRadius: Number.isFinite(value) ? value : undefined })) }} /></label>
        <label className="field"><span>图片说明字号</span><NumberInput min={10} max={16} step={0.5} value={value.imageCaptionFontSize ?? inherited.imageCaptionFontSize} disabled={disabled} onChange={(event) => { const value = event.currentTarget.valueAsNumber; onChange((current) => ({ ...current, imageCaptionFontSize: Number.isFinite(value) ? value : undefined })) }} /></label>
      </>}
      {shows('color') && <>
        <label className="field"><span>品牌强调色</span><input type="color" value={value.accentColor ?? themes.find((theme) => theme.id === themeId)?.accent ?? '#07c160'} disabled={disabled} onChange={(event) => onChange((current) => ({ ...current, accentColor: event.target.value }))} /></label>
        <label className="field"><span>正文文字色</span><input type="color" value={value.textColor ?? inherited.textColor} disabled={disabled} onChange={(event) => onChange((current) => ({ ...current, textColor: event.target.value }))} /></label>
      </>}
      {shows('reading') && <>
        <label className="layout-checkbox-field"><input type="checkbox" checked={value.paragraphFirstLineIndent ?? false} disabled={disabled} onChange={(event) => onChange((current) => ({ ...current, paragraphFirstLineIndent: event.target.checked }))} /><span>段首缩进两个字</span></label>
      </>}
      {shows('structure') && <>
        {platform === 'wechat' && <label className="layout-checkbox-field"><input type="checkbox" checked={value.showTitleInBody ?? false} disabled={disabled} onChange={(event) => onChange((current) => ({ ...current, showTitleInBody: event.target.checked }))} /><span>在正文中重复显示公众号标题</span></label>}
        {brandSourceHint && <p className="micro-copy layout-brand-source">{brandSourceHint}</p>}
        <label className="field layout-brand-field"><span>固定开篇说明</span><textarea rows={2} maxLength={1200} value={value.brandHeaderText ?? ''} disabled={disabled} placeholder="例如：栏目定位、作者说明或内容提示" onChange={(event) => onChange((current) => ({ ...current, brandHeaderText: event.target.value }))} /></label>
        <label className="field layout-brand-field"><span>固定文末署名</span><textarea rows={2} maxLength={1200} value={value.brandFooterText ?? ''} disabled={disabled} placeholder="例如：关注提示、版权说明或品牌落款" onChange={(event) => onChange((current) => ({ ...current, brandFooterText: event.target.value }))} /></label>
      </>}
    </div>
  )
}

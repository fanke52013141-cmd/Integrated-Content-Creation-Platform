import type { LayoutStyleConfig, LayoutTemplateSection } from './contracts.js'

export const DEFAULT_LAYOUT_SECTION_ORDER = ['brandHeader', 'title', 'body', 'references', 'brandFooter'] as const satisfies readonly LayoutTemplateSection[]

export function resolveLayoutSectionOrder(order?: readonly LayoutTemplateSection[]): readonly LayoutTemplateSection[] {
  if (Array.isArray(order) && order.length === DEFAULT_LAYOUT_SECTION_ORDER.length &&
      DEFAULT_LAYOUT_SECTION_ORDER.every(section => order.includes(section))) return order
  return DEFAULT_LAYOUT_SECTION_ORDER
}

export const DEFAULT_STYLE_CONFIG: LayoutStyleConfig = {
  bodyFontSize: 16,
  bodyLineHeight: 1.8,
  paragraphSpacing: 16,
  paragraphFirstLineIndent: false,
  bodyFontFamily: 'system',
  heading2FontSize: 20,
  heading3FontSize: 17,
  heading2Variant: 'accent-bar',
  quoteVariant: 'bar',
  imageRadius: 6,
  imageCaptionFontSize: 12,
  showTitleInBody: false,
  brandHeaderText: '',
  brandFooterText: ''
}

export function normalizeStyleConfig(config?: LayoutStyleConfig): LayoutStyleConfig {
  return { ...DEFAULT_STYLE_CONFIG, ...Object.fromEntries(Object.entries(config ?? {}).filter(([, value]) => value !== undefined)) }
}

export function sameStyleConfig(left: LayoutStyleConfig, right: LayoutStyleConfig): boolean {
  const a = normalizeStyleConfig(left)
  const b = normalizeStyleConfig(right)
  return (a.calloutVariant ?? 'tag') === (b.calloutVariant ?? 'tag') &&
    resolveLayoutSectionOrder(a.sectionOrder).join(',') === resolveLayoutSectionOrder(b.sectionOrder).join(',') &&
    ([
    'bodyFontSize', 'bodyLineHeight', 'paragraphSpacing', 'paragraphFirstLineIndent', 'bodyFontFamily',
    'heading2FontSize', 'heading3FontSize', 'heading2Variant', 'quoteVariant', 'imageRadius',
    'imageCaptionFontSize', 'accentColor', 'textColor', 'showTitleInBody', 'brandHeaderText', 'brandFooterText'
  ] as const)
    .every((key) => a[key] === b[key])
}

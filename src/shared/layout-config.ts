import type { LayoutPlatform, LayoutPresetPackage, LayoutStyleConfig, LayoutTemplateSection } from './contracts.js'

export const LAYOUT_ENGINE = 'mly-layout-v8'

/** 柠檬实验室：纸张与墨色之外，只用三种浅底。卡片含义由文字标明，不靠颜色猜测。 */
export const LEMON_PALETTE = {
  ink: '#34433F', body: '#43524E', paper: '#F9FAF8', grey: '#F4F5F4',
  goose: '#FFF5CE', avocado: '#E8EFDA', mist: '#E6F1F2'
} as const

/** 文章内容使用的单色纸墨；仅用于模板和选择器色样，不覆盖软件界面令牌。 */
export const GOOSE_PALETTE = {
  ink: '#292720', muted: '#625D52', paper: '#FFFEFB', line: '#E9E2D1',
  mark: '#FFE486', highlight: '#FFF0B3', neutral: '#F5F2EB'
} as const

export const DEFAULT_LAYOUT_SECTION_ORDER = ['brandHeader', 'title', 'body', 'references', 'brandFooter'] as const satisfies readonly LayoutTemplateSection[]

export function resolveLayoutSectionOrder(order?: readonly LayoutTemplateSection[]): readonly LayoutTemplateSection[] {
  if (Array.isArray(order) && order.length === DEFAULT_LAYOUT_SECTION_ORDER.length &&
      DEFAULT_LAYOUT_SECTION_ORDER.every(section => order.includes(section))) return order
  return DEFAULT_LAYOUT_SECTION_ORDER
}

/** 空值代表继承主题。不能把控件占位数值写进快照，尤其不能把显式的 20px
 * 与「跟随主题」混为一谈。历史版本中已经保存的参数仍按显式设置读取。 */
export const DEFAULT_STYLE_CONFIG: LayoutStyleConfig = {}

/** 仅供编辑器显示实际继承的值，渲染只读取用户明确指定的差异项。 */
const base = {
  bodyFontSize: 16, bodyLineHeight: 1.8, paragraphSpacing: 16, textColor: '#2b2b2b',
  heading2FontSize: 20, heading3FontSize: 17, imageRadius: 6, imageCaptionFontSize: 12
}
const inheritedControls: Record<string, Partial<typeof base>> = {
  editorial: { bodyLineHeight: 1.95, paragraphSpacing: 20, textColor: '#374151', heading2FontSize: 21, heading3FontSize: 18, imageRadius: 12, imageCaptionFontSize: 13 },
  modern: { bodyLineHeight: 1.9, paragraphSpacing: 18, textColor: '#334155', imageRadius: 14, imageCaptionFontSize: 12.5 },
  forest: { bodyLineHeight: 1.95, paragraphSpacing: 20, textColor: '#374151', imageRadius: 12 },
  ink: { bodyLineHeight: 2.05, paragraphSpacing: 22, textColor: '#44403c', imageRadius: 4, imageCaptionFontSize: 12.5 },
  magazine: { textColor: '#262626' },
  'tech-blue': { textColor: '#2d3748' },
  'warm-paper': { textColor: '#3f3a34' },
  minimal: { textColor: '#111111' },
  'ai-explainer': { textColor: '#223247' },
  'goose-paper': { bodyLineHeight: 1.75, paragraphSpacing: 12, textColor: GOOSE_PALETTE.ink, heading2FontSize: 21, heading3FontSize: 17, imageRadius: 16, imageCaptionFontSize: 13 },
  'lemon-lab': { bodyLineHeight: 1.82, paragraphSpacing: 13, textColor: LEMON_PALETTE.body, heading2FontSize: 22, heading3FontSize: 18, imageRadius: 20, imageCaptionFontSize: 13 }
}

export function themeControlDefaults(themeId: string): typeof base {
  return { ...base, ...inheritedControls[themeId] }
}

export function normalizeStyleConfig(config?: LayoutStyleConfig): LayoutStyleConfig {
  return Object.fromEntries(Object.entries(config ?? {}).filter(([, value]) => value !== undefined))
}

/** 仅这些开关有跨主题的固定默认值。 */
const fixedDefaults = {
  paragraphFirstLineIndent: false, bodyFontFamily: 'system', showTitleInBody: false,
  brandHeaderText: '', brandFooterText: ''
}

export function sameStyleConfig(left: LayoutStyleConfig, right: LayoutStyleConfig): boolean {
  const a = { ...fixedDefaults, ...normalizeStyleConfig(left) }
  const b = { ...fixedDefaults, ...normalizeStyleConfig(right) }
  return (a.calloutVariant ?? 'tag') === (b.calloutVariant ?? 'tag') &&
    resolveLayoutSectionOrder(a.sectionOrder).join(',') === resolveLayoutSectionOrder(b.sectionOrder).join(',') &&
    ([
    'bodyFontSize', 'bodyLineHeight', 'paragraphSpacing', 'paragraphFirstLineIndent', 'bodyFontFamily',
    'heading2FontSize', 'heading3FontSize', 'heading2Variant', 'quoteVariant', 'imageRadius',
    'imageCaptionFontSize', 'accentColor', 'textColor', 'showTitleInBody', 'brandHeaderText', 'brandFooterText'
  ] as const)
    .every((key) => a[key] === b[key])
}

/** 旧稿重排、旧模板/账号/草稿读取及旧包导入时恢复 v1–v7 隐式参数。
 * 保存的 HTML 永不重算；重排仍使用新版的易读性保障。v8 只沿用显式覆盖。 */
export function styleForReflow(config: LayoutStyleConfig | undefined, engine: string | undefined, platform: LayoutPlatform): LayoutStyleConfig {
  const explicit = normalizeStyleConfig(config)
  if (platform === 'xiaohongshu' || !/^mly-layout-v[1-7]$/.test(engine ?? '')) return explicit
  return {
    ...(platform === 'wechat' ? {
      bodyFontSize: 16, bodyLineHeight: 1.8, paragraphSpacing: 16,
      heading2FontSize: 20, heading3FontSize: 17, imageRadius: 6, imageCaptionFontSize: 12
    } : {}),
    heading2Variant: 'accent-bar', quoteVariant: 'bar', ...explicit
  }
}

/** v1 包没有记录投放平台；在目标平台按当时的规则补齐默认值。v2 原样继承。 */
export function styleFromPreset(bundle: LayoutPresetPackage, platform: LayoutPlatform): LayoutStyleConfig {
  return styleForReflow(bundle.styleConfig, bundle.schemaVersion === 1 ? 'mly-layout-v7' : LAYOUT_ENGINE, platform)
}

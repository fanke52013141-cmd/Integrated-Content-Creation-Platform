import { z } from 'zod'
import type { LayoutPresetPackage } from '../../shared/contracts.js'
import { DEFAULT_LAYOUT_SECTION_ORDER } from '../../shared/layout-config.js'
import { assertPortableLayoutCss } from './layout-preset-css.js'
import { listLayoutThemes } from './layout-themes.js'

export const layoutStyleConfigSchema = z.object({
  bodyFontSize: z.number().min(13).max(20).optional(),
  bodyLineHeight: z.number().min(1.4).max(2.2).optional(),
  paragraphSpacing: z.number().int().min(8).max(32).optional(),
  paragraphFirstLineIndent: z.boolean().optional(),
  bodyFontFamily: z.enum(['system', 'serif']).optional(),
  heading2FontSize: z.number().int().min(16).max(26).optional(),
  heading3FontSize: z.number().int().min(14).max(22).optional(),
  heading2Variant: z.enum(['accent-bar', 'underline', 'filled']).optional(),
  quoteVariant: z.enum(['bar', 'card', 'plain']).optional(),
  imageRadius: z.number().int().min(0).max(24).optional(),
  imageCaptionFontSize: z.number().multipleOf(0.5).min(10).max(16).optional(),
  accentColor: z.string().regex(/^#[\da-fA-F]{6}$/).optional(),
  textColor: z.string().regex(/^#[\da-fA-F]{6}$/).optional(),
  showTitleInBody: z.boolean().optional(),
  brandHeaderText: z.string().max(1200).optional(),
  brandFooterText: z.string().max(1200).optional(),
  sectionOrder: z.array(z.enum(DEFAULT_LAYOUT_SECTION_ORDER)).length(DEFAULT_LAYOUT_SECTION_ORDER.length)
    .refine(order => new Set(order).size === order.length, '版式区块顺序不能包含重复项').optional(),
  calloutVariant: z.enum(['tag', 'outline', 'tinted']).optional()
}).strict()

const layoutPresetPackageSchema = z.object({
  format: z.literal('moliu-layout-preset'),
  schemaVersion: z.union([z.literal(1), z.literal(2)]),
  exportedAt: z.string().datetime(),
  themeId: z.string().trim().min(1).max(60),
  styleConfig: layoutStyleConfigSchema,
  customCss: z.string().max(20_000).optional()
}).strict()

const presetInput = layoutPresetPackageSchema.pick({ themeId: true, styleConfig: true, customCss: true }).strict()

export function readLayoutPreset(raw: unknown): LayoutPresetPackage {
  const bundle = layoutPresetPackageSchema.parse(raw)
  if (bundle.schemaVersion === 1 && !Number.isInteger(bundle.styleConfig.imageCaptionFontSize ?? 12)) {
    throw new Error('旧版式包的图注字号必须是整数')
  }
  if (!listLayoutThemes().some(theme => theme.id === bundle.themeId)) throw new Error('版式包中的主题不存在或当前版本不支持')
  assertPortableLayoutCss(bundle.customCss)
  return bundle
}

export function makeLayoutPreset(raw: unknown): LayoutPresetPackage {
  const input = presetInput.parse(raw)
  return readLayoutPreset({ format: 'moliu-layout-preset', schemaVersion: 2, exportedAt: new Date().toISOString(), ...input })
}

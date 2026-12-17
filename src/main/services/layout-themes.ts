import type { LayoutStyleConfig } from '../../shared/contracts.js'
import { LEMON_PALETTE as lemon, GOOSE_PALETTE as goose } from '../../shared/layout-config.js'
import { GOOSE_CSS } from './layout-goose.js'
import { contrastRatio } from '../../shared/render-measure.js'

/**
 * 排版主题注册表：纯静态、无 DB 依赖。
 * 约束（微信兼容）：
 * - 选择器全部作用域在 .mly-body 下；
 * - 只用微信白名单内的 CSS 属性（margin/padding/color/font/border/background/line-height/text-align 等）；
 * - 禁用伪元素与 media query（微信会剥掉）；
 * - 代码高亮使用内置 hljs 色板（juice 会把类样式内联进 span）。
 */

/**
 * 文章类型与主题元信息的类型定义放在共享契约里，
 * 主进程与渲染层引用同一份，避免两处漂移。
 */
import type { ArticleGenre, LayoutGenreInfo, LayoutGenrePreset, LayoutThemeInfo } from '../../shared/contracts.js'

export type { ArticleGenre, LayoutThemeInfo }

/** 文章类型的中文名与一句话说明。用于界面分组与推荐 */
export const ARTICLE_GENRES: Array<{ id: ArticleGenre; label: string; hint: string }> = [
  { id: 'tutorial', label: '教程 / 攻略', hint: '步骤清晰、代码与列表多' },
  { id: 'analysis', label: '深度分析', hint: '长文、观点鲜明、需要目录' },
  { id: 'professional', label: '专业 / 科技', hint: '克制、理性、信息密度高' },
  { id: 'narrative', label: '叙事 / 随笔', hint: '阅读体验优先、氛围感' },
  { id: 'listicle', label: '清单 / 盘点', hint: '条目式、轻快' }
]

export interface LayoutThemeDef extends LayoutThemeInfo {
  tokens: LayoutThemeTokens
  css: string
}

/**
 * 代码高亮色板（浅底深字，公众号白底安全）
 *
 * 注意：这里只保留 hljs-* 色板规则。代码块的容器样式（背景、圆角、内边距）
 * 已由 article-layout-service 的 renderCodeBlock 用内联 style 直接生成，
 * 不再依赖 pre / code 标签——<pre> 不在微信白名单内，会导致代码块散架。
 * 颜色类名仍需保留：juice 靠它把高亮色转成内联 style。
 */
const HLJS_CSS = `
.mly-body .hljs-keyword, .mly-body .hljs-selector-tag, .mly-body .hljs-literal { color: #c678dd; }
.mly-body .hljs-string, .mly-body .hljs-attr { color: #98c379; }
.mly-body .hljs-number, .mly-body .hljs-symbol { color: #d19a66; }
.mly-body .hljs-title, .mly-body .hljs-name { color: #61afef; }
.mly-body .hljs-comment, .mly-body .hljs-quote { color: #5c6370; font-style: italic; }
.mly-body .hljs-built_in, .mly-body .hljs-type { color: #e5c07b; }`

/**
 * 字体策略（官方规范"不建议设置任何 font-family"）：
 * 正文/标题不再声明 font-family，跟随微信默认字体栈（mp-quote, PingFang SC, system-ui…），
 * 层级由字号/字重承担；避免 iOS 17+ 因字体栈映射差异出现字号/字距渲染不一致。
 * 代码块保留 monospace（行内单字体，业界通行）；衬线仅作为用户显式 opt-in 的实验项保留。
 */
const SERIF_STACK = "Georgia, 'Songti SC', 'Noto Serif SC', SimSun, serif"

/**
 * 主题设计 token（L2 主题体系的底座）。
 * 新增主题只需给出 tokens +（可选）extra 追加规则；
 * 公共元素结构由下方配方表统一提供，主题差异不再靠复制整段 CSS。
 */
export interface LayoutThemeTokens {
  /** 主色：只在锚点出现（强调、标题竖条、表头、序号），不承担正文阅读 */
  accent: string
  /** 正文颜色 */
  text: string
}

/**
 * 元素级配方表（L2）：每个元素一段 CSS 生成器，按数组顺序拼接。
 * 拼接结果与历史模板逐字节一致（tests/layout-golden 基线锁定）——
 * 调整措辞、顺序、增删规则都会被 golden 测试拦截，改视觉必须显式重生成基线。
 */
export const LAYOUT_ELEMENT_RECIPES: Array<{ key: string; css: (tokens: LayoutThemeTokens) => string }> = [
  { key: 'body', css: t => `.mly-body { font-size: 16px; color: ${t.text}; line-height: 1.8; letter-spacing: 0.3px; word-break: break-word; }` },
  { key: 'title', css: t => `.mly-title { font-size: 22px; font-weight: 700; line-height: 1.45; color: ${t.text}; margin: 0 0 22px; }` },
  { key: 'h2', css: t => `.mly-body h2 { font-size: 20px; font-weight: 700; color: ${t.text}; margin: 32px 0 14px; padding-left: 10px; border-left: 4px solid ${t.accent}; line-height: 1.5; }` },
  { key: 'h3', css: t => `.mly-body h3 { font-size: 17px; font-weight: 700; color: ${t.text}; margin: 24px 0 10px; line-height: 1.5; }` },
  { key: 'h4', css: t => `.mly-body h4 { font-size: 15px; font-weight: 700; color: ${t.text}; margin: 18px 0 8px; }` },
  { key: 'p', css: () => `.mly-body p { margin: 0 0 16px; font-size: 16px; line-height: 1.8; }` },
  { key: 'strong', css: t => `.mly-body strong { color: ${t.accent}; font-weight: 700; }` },
  { key: 'em', css: t => `.mly-body em { font-style: normal; color: ${t.accent}; }` },
  { key: 'a', css: t => `.mly-body a { color: ${t.accent}; text-decoration: none; border-bottom: 1px solid ${t.accent}; }` },
  { key: 'list', css: () => `.mly-body ul, .mly-body ol { margin: 0 0 16px; padding-left: 22px; }` },
  { key: 'li', css: () => `.mly-body li { margin: 6px 0; line-height: 1.8; }` },
  { key: 'li-marker', css: t => `.mly-body li::marker { color: ${t.accent}; }` },
  { key: 'blockquote', css: t => `.mly-body blockquote { margin: 18px 0; padding: 12px 16px; border-left: 4px solid ${t.accent}; background: #f7f8fa; color: #595959; font-size: 14px; border-radius: 0 6px 6px 0; }` },
  { key: 'blockquote-p', css: () => `.mly-body blockquote p { margin: 0 0 8px; font-size: 14px; }` },
  { key: 'blockquote-p-last', css: () => `.mly-body blockquote p:last-child { margin-bottom: 0; }` },
  { key: 'code', css: () => `.mly-body code { font-family: 'SF Mono', Consolas, Menlo, monospace; font-size: 13px; background: #f2f3f5; color: #c7254e; padding: 2px 6px; border-radius: 4px; }` },
  { key: 'table', css: () => `.mly-body table { width: 100%; border-collapse: collapse; margin: 18px 0; font-size: 13.5px; }` },
  { key: 'th', css: t => `.mly-body th { background: ${t.accent}; color: #ffffff; font-weight: 600; padding: 9px 10px; border: 1px solid ${t.accent}; text-align: left; }` },
  { key: 'td', css: t => `.mly-body td { padding: 8px 10px; border: 1px solid #e8e8e8; color: ${t.text}; }` },
  { key: 'td-even', css: () => `.mly-body tr:nth-child(2n) td { background: #fafafa; }` },
  { key: 'img', css: () => `.mly-body img { max-width: 100%; border-radius: 6px; margin: 6px auto; display: block; }` },
  { key: 'image-block', css: () => `.mly-body .mly-image-block { display: block; margin: 18px 0; text-align: center; }` },
  { key: 'image-caption', css: () => `.mly-body .mly-image-caption { display: block; margin-top: 7px; color: #888888; font-size: 12px; line-height: 1.6; text-align: center; }` },
  { key: 'figcaption', css: () => `.mly-body figcaption { margin-top: 7px; color: #888888; font-size: 12px; line-height: 1.6; text-align: center; }` },
  { key: 'brand-header', css: t => `.mly-body .mly-brand-header { margin: 0 0 22px; padding: 12px 14px; color: #666666; background: #f7f8fa; border-left: 3px solid ${t.accent}; font-size: 13px; line-height: 1.75; }` },
  { key: 'brand-footer', css: () => `.mly-body .mly-brand-footer { margin: 26px 0 0; padding: 14px 0 0; color: #888888; border-top: 1px solid #e8e8e8; font-size: 12px; line-height: 1.75; }` },
  { key: 'hr', css: () => `.mly-body hr { border: none; border-top: 1px solid #e8e8e8; margin: 28px 0; }` },
  { key: 'sup', css: t => `.mly-body sup { font-size: 11px; color: ${t.accent}; }` },
  { key: 'refs', css: () => `.mly-refs { margin-top: 30px; padding: 14px 16px; background: #f7f8fa; border-radius: 8px; font-size: 13px; color: #595959; }` },
  { key: 'refs-h3', css: t => `.mly-refs h3 { font-size: 14px; margin: 0 0 8px; color: ${t.text}; }` },
  { key: 'refs-p', css: () => `.mly-refs p { margin: 4px 0; font-size: 13px; line-height: 1.7; word-break: break-all; }` }
]

function baseCss(tokens: LayoutThemeTokens): string {
  return '\n' + LAYOUT_ELEMENT_RECIPES.map(recipe => recipe.css(tokens)).join('\n') + componentCss(tokens.accent, tokens.text)
}

/**
 * 版式组件样式。
 *
 * 用类名而非内联 style，好处是 juice 内联时会自动带上这里的声明，
 * 组件因此能跟随主题换色，不需要在渲染层为每个主题写一份。
 *
 * 视觉规范（来自实践检验，不是主观审美）：
 * - 主色只在锚点出现，不承担正文阅读；
 * - 强调用左竖条 / 药丸标签，不用四周虚线框（虚线框笨重抢戏，仅留给"待补素材"占位）；
 * - 约九成文字交给中性灰阶，彩色只做点缀。
 */
function componentCss(accent: string, text: string): string {
  return `
/* ── 引言卡：开头三行决定读者是否继续读，需要与正文有明确区隔 ── */
.mly-lead { margin: 0 0 24px; padding: 16px 20px; background: #f7f8fa; border-left: 4px solid ${accent}; border-radius: 0 8px 8px 0; }
.mly-lead p { margin: 0; font-size: 15px; line-height: 1.85; color: ${text}; }

/* ── 金句卡：核心观点的视觉锚点，居中 + 上下细线，与 lead（左竖条）区分 ── */
.mly-hero { margin: 26px 0; padding: 18px 8px; text-align: center; border-top: 1px solid ${accent}; border-bottom: 1px solid ${accent}; }
.mly-hero p { margin: 0; font-size: 17px; font-weight: 700; line-height: 1.9; letter-spacing: 1px; color: ${text}; }

/* ── 章节编号：h2/h3 前缀的序号标记，主色承担锚点 ── */
.mly-secnum { color: ${accent}; font-weight: 700; }

/* ── 金句块：核心观点的视觉锚点，比普通引用更强调 ── */
.mly-quote { margin: 0 0 24px; padding: 16px 20px; background: #f7f8fa; border-left: 4px solid ${accent}; border-radius: 0 8px 8px 0; }
.mly-quote p { margin: 0; font-size: 16px; font-weight: 700; line-height: 1.8; color: ${text}; }

/* ── 提示块：类型由小标签区分，内容用于补充说明而非强调 ── */
.mly-callout { margin: 0 0 24px; padding: 14px 18px; background: #f7f8fa; border-left: 4px solid ${accent}; border-radius: 0 8px 8px 0; }
.mly-callout-tag { display: inline-block; background: ${accent}; color: #ffffff; font-size: 12px; font-weight: 700; padding: 2px 10px; border-radius: 4px; margin: 0 0 8px; }
.mly-callout-body { margin: 0; font-size: 14px; line-height: 1.8; color: #595959; }

/* ── 目录：长文（>2000 字）的导航入口 ── */
.mly-toc { margin: 0 0 28px; padding: 14px 18px; background: #fafafa; border: 1px solid #ebebeb; border-radius: 8px; }
.mly-toc-title { margin: 0 0 10px; font-size: 13px; font-weight: 700; color: ${text}; }
.mly-toc-item { margin: 0 0 6px; font-size: 13.5px; line-height: 1.7; color: #595959; }

/* ── 序号药丸：清单 / 步骤类内容的序号标记 ── */
.mly-step { margin: 0 0 18px; }
.mly-step-badge { display: inline-block; background: ${accent}; color: #ffffff; font-size: 13px; font-weight: 700; padding: 1px 9px; border-radius: 5px; margin-right: 8px; }
.mly-step-title { font-size: 15px; font-weight: 700; line-height: 1.6; color: ${text}; }

/* ── 分割线变体：带装饰的点线，替代默认 hr 的生硬 ── */
.mly-divider { margin: 30px 0; text-align: center; font-size: 13px; color: #bfbfbf; letter-spacing: 6px; }

/* ── 表格：微信里原生表格很窄，长文本会把整列撑爆 ──
   改进要点：
   1. word-break 让长内容在单元格内换行，而不是把表格撑出屏幕
   2. line-height 收紧，表格行高过高在手机上很占地
   3. 短表保留单行表头；四列起允许表头换行，避免把 375px 正文撑宽
   4. 用 border-collapse 而非 separate，避免微信里边框重叠变粗 */
.mly-body table { font-size: 13px; table-layout: auto; }
.mly-body th, .mly-body td { padding: 7px 8px; line-height: 1.6; word-break: break-word; overflow-wrap: break-word; }
.mly-body th { text-align: left; white-space: nowrap; }
.mly-body tr th:first-child:nth-last-child(n+4),
.mly-body tr th:first-child:nth-last-child(n+4) ~ th { white-space: normal; }
/* 数字列右对齐更易读：纯数字（整数/小数/百分数）的单元格由脚本标记后应用 */
.mly-body td.mly-num { text-align: right; font-variant-numeric: tabular-nums; }

/* ── 宽表格提示：微信不支持滚动容器，只能用文字告诉读者可以滑动 ── */
.mly-table-hint { margin: -8px 0 20px; font-size: 12px; color: #8c8c8c; text-align: center; }`
}

function buildTheme(def: {
  id: string
  name: string
  description: string
  accent: string
  suitedFor: ArticleGenre[]
  personality: string
  text?: string
  surface?: string
  extra?: string
}): LayoutThemeDef {
  const tokens: LayoutThemeTokens = { accent: def.accent, text: def.text ?? '#2b2b2b' }
  return {
    id: def.id,
    name: def.name,
    description: def.description,
    accent: def.accent,
    suitedFor: def.suitedFor,
    personality: def.personality,
    surface: def.surface,
    tokens,
    css: def.id === 'goose-paper' ? GOOSE_CSS : baseCss(tokens) + (def.extra ?? '') + (def.id === 'lemon-lab' ? '' : HLJS_CSS)
  }
}

export const LAYOUT_THEMES: LayoutThemeDef[] = [
  buildTheme({
    id: 'editorial',
    name: '编辑部',
    description: '杂志式层级、暖铜强调与舒适长文行距',
    accent: '#b45309',
    suitedFor: ['analysis', 'narrative'],
    personality: '有编辑感但不端着，适合观点、长文与品牌内容',
    text: '#1f2937',
    surface: '#ffffff',
    extra: `
.mly-body { color: #1f2937; font-size: 16px; line-height: 1.92; letter-spacing: 0.35px; }
.mly-title { color: #111827; font-size: 24px; font-weight: 800; line-height: 1.42; letter-spacing: -0.4px; margin: 0 0 26px; }
.mly-body h2 { color: #111827; font-size: 21px; font-weight: 750; line-height: 1.5; margin: 38px 0 16px; padding: 0 0 10px; border-left: none; border-bottom: 2px solid #d1d5db; }
.mly-body h3 { color: #374151; font-size: 18px; font-weight: 700; line-height: 1.55; margin: 28px 0 12px; }
.mly-body h4 { color: #4b5563; font-size: 16px; margin: 22px 0 10px; }
.mly-body p { color: #374151; font-size: 16px; line-height: 1.95; margin: 0 0 20px; }
.mly-body strong { color: #b45309; font-weight: 750; }
.mly-body em { color: #9a3412; }
.mly-body a { color: #b45309; border-bottom: 1px solid #d6b28a; }
.mly-body ul, .mly-body ol { margin: 0 0 22px; padding-left: 25px; }
.mly-body li { margin: 10px 0; line-height: 1.85; }
.mly-body li::marker { color: #b45309; }
.mly-body blockquote { margin: 26px 0; padding: 18px 20px; color: #4b5563; background: #f9fafb; border-left: 4px solid #b45309; border-radius: 0 10px 10px 0; font-size: 15px; line-height: 1.85; }
.mly-body blockquote p { color: #4b5563; font-size: 15px; line-height: 1.85; }
.mly-body img { margin: 26px auto; border-radius: 12px; }
.mly-body .mly-image-caption, .mly-body figcaption { margin-top: 10px; color: #6b7280; font-size: 13px; line-height: 1.65; }
.mly-body th { color: #ffffff; background: #374151; border-color: #374151; padding: 10px 12px; }
.mly-body td { color: #374151; border-color: #e5e7eb; padding: 10px 12px; }
.mly-body tr:nth-child(2n) td { background: #f9fafb; }
.mly-lead { margin: 0 0 26px; padding: 20px 22px; background: #f9fafb; border-left: 4px solid #b45309; border-radius: 0 12px 12px 0; }
.mly-lead p { color: #374151; font-size: 15.5px; line-height: 1.9; }
.mly-hero { margin: 30px 0; padding: 24px 14px; border-top: 2px solid #b45309; border-bottom: 2px solid #b45309; }
.mly-hero p { color: #111827; font-size: 18px; line-height: 1.85; }
.mly-quote, .mly-callout { margin: 0 0 26px; padding: 18px 20px; background: #f9fafb; border-left: 4px solid #b45309; border-radius: 0 10px 10px 0; }
.mly-callout { background: #fff7ed; }
.mly-callout-tag { background: #b45309; }
.mly-callout-body { color: #57534e; }
.mly-toc { margin: 0 0 30px; padding: 18px 20px; background: #f9fafb; border: 1px solid #e5e7eb; border-radius: 10px; }
.mly-toc-title { color: #111827; }
.mly-toc-item { color: #4b5563; line-height: 1.8; }
.mly-step-badge { background: #b45309; }
.mly-brand-header { color: #6b7280; background: #f9fafb; border-left: 3px solid #b45309; }
.mly-brand-footer { color: #6b7280; border-top-color: #e5e7eb; }
.mly-refs { color: #4b5563; background: #f9fafb; border-radius: 10px; }
.mly-refs h3 { color: #111827; }
`
  }),
  buildTheme({
    id: 'modern',
    name: '现代极简',
    description: '清晰蓝调、轻卡片与利落标题，适合干货与产品内容',
    accent: '#2563eb',
    suitedFor: ['tutorial', 'listicle', 'professional'],
    personality: '干净、轻快、信息层级明确，适合教程与清单',
    text: '#0f172a',
    surface: '#ffffff',
    extra: `
.mly-body { color: #0f172a; font-size: 16px; line-height: 1.85; letter-spacing: 0.2px; }
.mly-title { color: #0f172a; font-size: 24px; font-weight: 800; line-height: 1.4; margin: 0 0 24px; }
.mly-body h2 { color: #0f172a; font-size: 20px; font-weight: 750; line-height: 1.45; margin: 32px 0 14px; padding: 10px 14px; border-left: none; border-bottom: none; border-radius: 8px; background: #eff6ff; }
.mly-body h3 { color: #1e3a8a; font-size: 17px; font-weight: 700; margin: 24px 0 10px; }
.mly-body h4 { color: #334155; font-size: 15px; }
.mly-body p { color: #334155; line-height: 1.9; margin: 0 0 18px; }
.mly-body strong { color: #2563eb; font-weight: 750; }
.mly-body em { color: #1d4ed8; }
.mly-body a { color: #2563eb; border-bottom: 1px solid #93c5fd; }
.mly-body li { margin: 8px 0; line-height: 1.8; }
.mly-body li::marker { color: #2563eb; }
.mly-body blockquote { margin: 22px 0; padding: 16px 18px; color: #475569; background: #f8fafc; border-left: none; border-radius: 10px; font-size: 15px; }
.mly-body blockquote p { color: #475569; font-size: 15px; }
.mly-body img { margin: 24px auto; border-radius: 14px; }
.mly-body .mly-image-caption, .mly-body figcaption { color: #64748b; font-size: 12.5px; }
.mly-body th { color: #ffffff; background: #2563eb; border-color: #2563eb; }
.mly-body td { color: #334155; border-color: #e2e8f0; }
.mly-body tr:nth-child(2n) td { background: #f8fafc; }
.mly-lead { margin: 0 0 24px; padding: 18px 20px; background: #eff6ff; border-left: 4px solid #2563eb; border-radius: 0 10px 10px 0; }
.mly-hero { margin: 26px 0; padding: 22px 14px; border-top: 1px solid #bfdbfe; border-bottom: 1px solid #bfdbfe; }
.mly-hero p { color: #0f172a; }
.mly-quote, .mly-callout { margin: 0 0 24px; padding: 16px 18px; background: #f8fafc; border-left: 4px solid #2563eb; border-radius: 0 10px 10px 0; }
.mly-callout { background: #eff6ff; }
.mly-callout-tag { background: #2563eb; }
.mly-toc { background: #f8fafc; border-color: #e2e8f0; border-radius: 10px; }
.mly-step-badge { background: #2563eb; }
.mly-brand-header { background: #f8fafc; border-left-color: #2563eb; }
.mly-refs { background: #f8fafc; border-radius: 10px; }
`
  }),
  buildTheme({
    id: 'forest',
    name: '森林 calm',
    description: '低饱和绿、柔和底色与宽松留白，适合品牌与深度阅读',
    accent: '#166534',
    suitedFor: ['narrative', 'professional', 'analysis'],
    personality: '温和、安静、有呼吸感，适合品牌故事与深度分析',
    text: '#1f2937',
    surface: '#fbfdfb',
    extra: `
.mly-body { color: #1f2937; background: #fbfdfb; font-size: 16px; line-height: 1.95; letter-spacing: 0.3px; }
.mly-title { color: #14532d; font-size: 24px; font-weight: 750; line-height: 1.45; margin: 0 0 26px; }
.mly-body h2 { color: #14532d; font-size: 20px; font-weight: 700; line-height: 1.5; margin: 36px 0 15px; padding: 0 0 9px; border-left: none; border-bottom: 1px solid #bbf7d0; }
.mly-body h3 { color: #166534; font-size: 17px; font-weight: 700; margin: 26px 0 11px; }
.mly-body p { color: #374151; line-height: 1.95; margin: 0 0 20px; }
.mly-body strong { color: #166534; font-weight: 750; }
.mly-body a { color: #166534; border-bottom: 1px solid #86efac; }
.mly-body li::marker { color: #166534; }
.mly-body blockquote { margin: 24px 0; padding: 18px 20px; color: #4b5563; background: #f0fdf4; border-left: 4px solid #166534; border-radius: 0 10px 10px 0; }
.mly-body blockquote p { color: #4b5563; }
.mly-body img { margin: 26px auto; border-radius: 12px; }
.mly-body th { color: #ffffff; background: #166534; border-color: #166534; }
.mly-body td { color: #374151; border-color: #dcfce7; }
.mly-body tr:nth-child(2n) td { background: #f0fdf4; }
.mly-lead { background: #f0fdf4; border-left-color: #166534; }
.mly-hero { border-top-color: #86efac; border-bottom-color: #86efac; }
.mly-quote, .mly-callout { background: #f0fdf4; border-left-color: #166534; }
.mly-callout-tag { background: #166534; }
.mly-toc { background: #f0fdf4; border-color: #dcfce7; }
.mly-step-badge { background: #166534; }
.mly-brand-header { background: #f0fdf4; border-left-color: #166534; }
.mly-refs { background: #f0fdf4; }
`
  }),
  buildTheme({
    id: 'ink',
    name: '墨色书房',
    description: '宣纸暖底、墨棕强调与书卷气引用，适合人文与随笔',
    accent: '#7c2d12',
    suitedFor: ['narrative', 'analysis'],
    personality: '安静、有书卷气，适合人文、书评与长叙事',
    text: '#292524',
    surface: '#fffcf7',
    extra: `
.mly-body { color: #292524; background: #fffcf7; font-size: 16px; line-height: 2; letter-spacing: 0.45px; }
.mly-title { color: #1c1917; font-size: 25px; font-weight: 700; line-height: 1.5; margin: 0 0 28px; letter-spacing: 0.02em; }
.mly-body h2 { color: #1c1917; font-size: 20px; font-weight: 700; line-height: 1.55; margin: 38px 0 16px; padding: 0 0 10px; border-left: none; border-bottom: 1px solid #d6c7b5; }
.mly-body h3 { color: #57534e; font-size: 17px; font-weight: 700; margin: 28px 0 12px; }
.mly-body p { color: #44403c; line-height: 2.05; margin: 0 0 22px; }
.mly-body strong { color: #7c2d12; font-weight: 750; }
.mly-body em { color: #92400e; }
.mly-body a { color: #7c2d12; border-bottom: 1px dashed #b45309; }
.mly-body li { margin: 10px 0; line-height: 1.95; }
.mly-body li::marker { color: #7c2d12; }
.mly-body blockquote { margin: 28px 0; padding: 16px 22px; color: #57534e; background: transparent; border-left: 3px solid #b45309; border-radius: 0; font-size: 15px; line-height: 2; }
.mly-body blockquote p { color: #57534e; font-size: 15px; line-height: 2; }
.mly-body img { margin: 28px auto; padding: 4px; border: 1px solid #e7dccb; border-radius: 4px; }
.mly-body .mly-image-caption, .mly-body figcaption { color: #78716c; font-size: 12.5px; letter-spacing: 0.08em; }
.mly-body th { color: #ffffff; background: #57534e; border-color: #57534e; }
.mly-body td { color: #44403c; border-color: #e7dccb; }
.mly-body tr:nth-child(2n) td { background: #faf5eb; }
.mly-lead { background: #faf5eb; border-left-color: #7c2d12; }
.mly-hero { border-top-color: #b45309; border-bottom-color: #b45309; }
.mly-quote, .mly-callout { background: #faf5eb; border-left-color: #7c2d12; }
.mly-callout-tag { background: #7c2d12; }
.mly-toc { background: #faf5eb; border-color: #e7dccb; }
.mly-step-badge { background: #7c2d12; }
.mly-brand-header { background: #faf5eb; border-left-color: #7c2d12; }
.mly-refs { background: #faf5eb; }
`
  }),
  buildTheme({
    id: 'wechat-green',
    name: '微信经典',
    description: '品牌绿点缀，百搭安全',
    accent: '#07c160',
    suitedFor: ['tutorial', 'listicle'],
    personality: '清晰友好，最不容易出错的选择'
  }),
  buildTheme({
    id: 'magazine',
    name: '杂志衬线',
    description: '衬线标题，编辑部质感',
    accent: '#1a1a1a',
    suitedFor: ['analysis', 'narrative'],
    personality: '端庄有分量，适合长文与观点内容',
    text: '#262626',
    extra: `
.mly-body h2 { border-left: none; border-bottom: 2px solid #1a1a1a; padding-left: 0; padding-bottom: 8px; }
.mly-body strong { color: #1a1a1a; text-decoration: underline; text-decoration-color: #c9a86a; text-underline-offset: 4px; }
.mly-body blockquote { background: transparent; border-left: 3px solid #c9a86a; }`
  }),
  buildTheme({
    id: 'tech-blue',
    name: '科技蓝',
    description: '冷色理性，适合科技与干货',
    accent: '#2b6cb0',
    suitedFor: ['tutorial', 'professional'],
    personality: '理性克制，代码与数据密集时最稳',
    text: '#2d3748',
    extra: `
.mly-body h2 { border-left: none; background: #ebf4ff; border-radius: 6px; padding: 8px 14px; }
.mly-body blockquote { background: #ebf4ff; border-left: 4px solid #2b6cb0; }`
  }),
  buildTheme({
    id: 'warm-paper',
    name: '暖纸',
    description: '米色暖调，适合生活与随笔',
    accent: '#b4632a',
    suitedFor: ['narrative', 'listicle'],
    personality: '温和亲近，适合讲故事和日常观察',
    text: '#3f3a34',
    extra: `
.mly-body { background: #fdfaf5; padding: 18px; border-radius: 10px; }
.mly-body h2 { border-left: none; color: #b4632a; padding-left: 0; }
.mly-body blockquote { background: #f6eee3; border-left: 4px solid #b4632a; color: #6b5d4f; }
.mly-body td { border-color: #eadfce; }
.mly-body tr:nth-child(2n) td { background: #faf3e9; }`
  }),
  buildTheme({
    id: 'minimal',
    name: '极简黑白',
    description: '去色相，靠字重与留白',
    accent: '#111111',
    suitedFor: ['professional', 'analysis'],
    personality: '克制到极致，适合严肃话题与高端品牌感',
    text: '#111111',
    extra: `
.mly-body h2 { border-left: none; padding-left: 0; letter-spacing: 0.05em; }
.mly-body strong { color: #111111; }
.mly-body a { color: #111111; border-bottom-color: #bbbbbb; }
.mly-body blockquote { background: #f5f5f5; border-left: 3px solid #111111; }`
  }),
  buildTheme({
    id: 'ai-explainer',
    name: 'AI 科普',
    description: '深墨蓝标题、浅底导语和独立重点卡，适合概念解释与实操教程',
    accent: '#294963',
    suitedFor: ['professional', 'tutorial'],
    personality: '先给读者一个清晰判断，再用例子和步骤讲透技术',
    text: '#223247',
    surface: '#ffffff',
    extra: `
.mly-body { font-size: 16px; line-height: 1.8; }
.mly-title { color: #172638; font-size: 25px; line-height: 1.42; margin-bottom: 24px; }
.mly-body h2 { margin: 32px 0 14px; color: #172638; }
.mly-body h3 { margin: 24px 0 10px; color: #294963; font-size: 17px; }
.mly-body blockquote { color: #223247; }
.mly-lead { margin: 0 0 24px; padding: 16px 18px; background: #edf2f7; border-left: 4px solid #294963; }
.mly-callout { margin: 20px 0; padding: 14px 16px; background: #ffffff; border: 1px solid #ccd8e3; }
.mly-body .mly-callout-tag { color: #ffffff; background: #294963; }
.mly-hero { margin: 24px 0; padding: 18px 12px; }
.mly-body th { background: #edf2f7; color: #172638; }
.mly-body figcaption, .mly-body .mly-image-caption { color: #515259; }
`
  }),
  buildTheme({
    id: 'lemon-lab',
    name: '柠檬实验室',
    description: '轻松易读的 AI 科普与动手实验',
    accent: lemon.ink,
    suitedFor: ['professional', 'tutorial'],
    personality: '用牛油果绿、鹅黄和雾青蓝区分概念、结论与示例',
    text: lemon.body,
    surface: lemon.paper,
    extra: `
.mly-body { line-height: 1.82; overflow-wrap: break-word; }
.mly-title { margin: 0 0 20px; color: ${lemon.ink}; font-size: 28px; line-height: 1.35; }
.mly-body p { margin: 0 0 13px; line-height: 1.82; }
.mly-body h2 { margin: 31px 0 9px; color: ${lemon.ink}; font-size: 22px; line-height: 1.43; padding: 0; border-left: 0; }
.mly-body h3 { margin: 23px 0 8px; color: ${lemon.ink}; font-size: 18px; line-height: 1.5; }
.mly-body h4 { margin: 18px 0 6px; color: ${lemon.ink}; font-size: 16px; }
.mly-body em { font-style: italic; color: ${lemon.ink}; }
.mly-body code { color: ${lemon.ink}; background: ${lemon.grey}; border-radius: 6px; }
.mly-body .mly-lead, .mly-body .mly-callout, .mly-body .mly-hero, .mly-body blockquote, .mly-body .mly-toc, .mly-body .mly-refs { margin: 17px 0 21px; padding: 16px 17px 17px; border: 0; border-left: 0; border-radius: 19px; background: ${lemon.grey}; color: ${lemon.body}; }
.mly-body .mly-lead { margin-top: 0; background: ${lemon.avocado}; }
.mly-body .mly-lead p, .mly-body .mly-callout p, .mly-body blockquote p { margin: 0 0 8px; font-size: 16px; line-height: 1.75; color: ${lemon.body}; }
.mly-body .mly-callout p:last-child, .mly-body .mly-lead p:last-child, .mly-body blockquote p:last-child { margin-bottom: 0; }
.mly-body .mly-callout-tip { background: ${lemon.mist}; }
.mly-body .mly-callout-ok, .mly-body .mly-callout-key, .mly-body .mly-hero { background: ${lemon.goose}; }
.mly-body .mly-hero { text-align: left; border-top: 0; border-bottom: 0; }
.mly-body .mly-hero p { margin: 0; color: ${lemon.ink}; font-size: 24px; line-height: 1.35; letter-spacing: 0; }
.mly-body .mly-toc-title { font-size: 15px; margin: 0 0 8px; }
.mly-body .mly-toc-item, .mly-body .mly-refs p { font-size: 14px; line-height: 1.7; margin: 0 0 6px; color: ${lemon.body}; }
.mly-body .mly-refs h3 { margin: 0 0 8px; font-size: 15px; }
.mly-body .mly-brand-header, .mly-body .mly-brand-footer { color: ${lemon.body}; padding: 0; background: transparent; border: 0; border-left: 0; border-top: 0; }
.mly-body .mly-brand-header p, .mly-body .mly-brand-footer p, .mly-body .mly-image-caption, .mly-body figcaption { color: ${lemon.body}; font-size: 13px; line-height: 1.6; }
.mly-body img { border-radius: 20px; }
.mly-body .mly-divider { color: ${lemon.body}; margin: 25px 0; }
.mly-body th { border: 0; background: ${lemon.mist}; color: ${lemon.ink}; white-space: normal; }
.mly-body td { border: 0; border-bottom: 1px solid ${lemon.grey}; }
.mly-body th:first-child { border-top-left-radius: 12px; }
.mly-body th:last-child { border-top-right-radius: 12px; }
.mly-body tr:nth-child(2n) td { background: ${lemon.grey}; }
.mly-body del, .mly-body s { color: ${lemon.ink}; background: ${lemon.grey}; border-radius: 4px; }
.mly-body .hljs-keyword, .mly-body .hljs-title, .mly-body .hljs-attr { color: ${lemon.ink}; font-weight: 700; }
.mly-body .hljs-comment, .mly-body .hljs-quote { font-style: italic; }
`
  }),
  buildTheme({
    id: 'goose-paper',
    name: '鹅黄透印',
    description: '轻量鹅黄标记、纸白底与紧凑时间线，适合 AI 科普和实验记录',
    accent: goose.ink,
    text: goose.ink,
    surface: goose.paper,
    suitedFor: ['professional', 'tutorial', 'analysis'],
    personality: '只标出关键结论，让读者在手机上顺着问题、证据和答案读下去'
  })
]

export const DEFAULT_LAYOUT_THEME_ID = 'editorial'

export function getLayoutTheme(id?: string): LayoutThemeDef {
  return LAYOUT_THEMES.find((theme) => theme.id === id) ?? LAYOUT_THEMES[0]
}

/** 面向界面的主题清单。含文章类型与视觉性格，供「按类型选主题」使用 */
export function listLayoutThemes(): LayoutThemeInfo[] {
  return LAYOUT_THEMES.map(({ id, name, description, accent, suitedFor, personality, surface }) => ({
    id, name, description, accent, suitedFor, personality, surface
  }))
}

/**
 * 按文章类型推荐主题。
 *
 * 命中规则：主题的 suitedFor 包含该类型则作为候选；候选中优先取注册顺序靠前者
 * （LAYOUT_THEMES 的顺序即推荐优先级，越靠前越"百搭安全"）。
 * 无匹配时回落到默认主题。
 */
export function recommendThemeForGenre(genre?: ArticleGenre): string {
  if (!genre) return DEFAULT_LAYOUT_THEME_ID
  return LAYOUT_THEMES.find((theme) => theme.suitedFor.includes(genre))?.id ?? DEFAULT_LAYOUT_THEME_ID
}

/** 某类型下所有适配主题的 id，供界面做「换一个」的候选列表 */
export function themesForGenre(genre?: ArticleGenre): string[] {
  if (!genre) return LAYOUT_THEMES.map((theme) => theme.id)
  const matched = LAYOUT_THEMES.filter((theme) => theme.suitedFor.includes(genre)).map((theme) => theme.id)
  return matched.length ? matched : [DEFAULT_LAYOUT_THEME_ID]
}

/**
 * 文章类型的一键排版预设（阶段三"更便捷"核心）。
 *
 * 选类型 = 装配：主题 + 样式微调 + 推荐组件一次到位，用户在此基础上微调即可成稿。
 * themeId 与 recommendThemeForGenre 同源（suitedFor 的首选）；styleConfig 只写
 * "与默认值不同的差异项"，避免预设和默认值漂移；components 用中文名，
 * 展示给用户的同时也作为 AI 排版的组件装配引导。
 */
export const GENRE_LAYOUT_PRESETS: Record<ArticleGenre, LayoutGenrePreset> = {
  tutorial: {
    themeId: 'modern',
    styleConfig: { heading2Variant: 'filled' },
    components: ['引言卡', '目录', '章节编号', '结论块'],
    reason: '步骤清晰，轻卡片标题与目录帮助读者快速定位'
  },
  analysis: {
    themeId: 'editorial',
    styleConfig: { heading2Variant: 'underline' },
    components: ['引言卡', '金句卡', '目录', '章节编号', '重点块'],
    reason: '长文观点鲜明，编辑部式层级与舒适行距更适合深度阅读'
  },
  professional: {
    themeId: 'modern',
    styleConfig: { heading2Variant: 'filled' },
    components: ['引言卡', '结论块', '提示块'],
    reason: '信息密度高，现代极简主题用清晰层级承载专业内容'
  },
  narrative: {
    themeId: 'editorial',
    styleConfig: { quoteVariant: 'plain' },
    components: ['金句卡', '分割线', '旁注'],
    reason: '氛围优先，编辑部主题的留白与引用更适合长叙事'
  },
  listicle: {
    themeId: 'modern',
    styleConfig: {},
    components: ['章节编号', '分割线', '结论块'],
    reason: '条目式内容用轻卡片标题与编号，扫读更轻松'
  }
}

export function genreLayoutPreset(genre?: ArticleGenre): LayoutGenrePreset {
  if (!genre) return { themeId: DEFAULT_LAYOUT_THEME_ID, styleConfig: {}, components: [], reason: '' }
  return GENRE_LAYOUT_PRESETS[genre] ?? { themeId: DEFAULT_LAYOUT_THEME_ID, styleConfig: {}, components: [], reason: '' }
}

/** 文章类型清单（含一键排版预设）。渲染层据此渲染分组标签与预设装配 */
export function listArticleGenres(): LayoutGenreInfo[] {
  return ARTICLE_GENRES.map(entry => ({ ...entry, preset: genreLayoutPreset(entry.id) }))
}

/** 自定义主题：用户粘贴的 CSS 原样参与内联（建议选择器以 .mly-body 开头），叠加在基础样式之上 */
export function buildCustomThemeCss(customCss: string): string {
  return baseCss({ accent: '#07c160', text: '#2b2b2b' }) + '\n' + customCss + HLJS_CSS
}
/** 基于现有主题追加受控的结构化参数，供账号版式版本和单篇覆盖共用。 */
export function buildLayoutThemeCss(themeId: string, config: LayoutStyleConfig = {}, customCss?: string): string {
  const safeNumber = (value: number | undefined, min: number, max: number): number | undefined =>
    value !== undefined && Number.isFinite(value) && value >= min && value <= max ? value : undefined
  const safeColor = (value: string | undefined): string | undefined =>
    value && /^#[\da-f]{3}(?:[\da-f]{3})?$/i.test(value) ? value : undefined
  const bodyFontSize = safeNumber(config.bodyFontSize, 13, 20)
  const bodyLineHeight = safeNumber(config.bodyLineHeight, 1.4, 2.2)
  const paragraphSpacing = safeNumber(config.paragraphSpacing, 8, 32)
  const heading2FontSize = safeNumber(config.heading2FontSize, 16, 26)
  const heading3FontSize = safeNumber(config.heading3FontSize, 14, 22)
  const imageRadius = safeNumber(config.imageRadius, 0, 24)
  const imageCaptionFontSize = safeNumber(config.imageCaptionFontSize, 10, 16)
  const accentColor = safeColor(config.accentColor)
  const textColor = safeColor(config.textColor)
  // 官方规范不建议设置 font-family：system（默认）不再输出任何字体声明，跟随微信默认栈；
  // serif 为用户显式 opt-in 的实验项（UI 上标注可能与真机有差异）
  const fontFamily = config.bodyFontFamily === 'serif' ? SERIF_STACK : undefined
  const accent = accentColor ?? getLayoutTheme(themeId).accent
  const { heading2Variant, quoteVariant } = config
  // 标签本身是 p，不能让正文颜色、缩进和段距盖掉它。表面与前景始终成对计算。
  const solid = readableInk(accent, '#ffffff')
  const calloutSurface = config.calloutVariant === 'tinted' ? tintHex(accent) : '#ffffff'
  const tagStyle = themeId === 'lemon-lab' && !accentColor && (!config.calloutVariant || config.calloutVariant === 'tag')
    ? `background: transparent; color: ${lemon.ink}; padding: 0;`
    : config.calloutVariant === 'outline' || config.calloutVariant === 'tinted'
    ? `background: transparent; color: ${readableInk(accent, calloutSurface)}; padding: 0;`
    : `background: ${solid}; color: #ffffff;`
  const emphasis = readableInk(accent, '#f5f5f5')
  const overrides = [
    bodyFontSize !== undefined ? `.mly-body,.mly-body p { font-size: ${bodyFontSize}px; }` : '',
    bodyLineHeight !== undefined ? `.mly-body,.mly-body p { line-height: ${bodyLineHeight}; }` : '',
    paragraphSpacing !== undefined ? `.mly-body p { margin-bottom: ${paragraphSpacing}px; }` : '',
    config.paragraphFirstLineIndent ? `.mly-body p { text-indent: 2em; } .mly-body blockquote p,.mly-body .mly-brand-header p,.mly-body .mly-brand-footer p { text-indent: 0; }` : '',
    fontFamily ? `.mly-body { font-family: ${fontFamily}; }` : '',
    heading2FontSize !== undefined ? `.mly-body h2 { font-size: ${heading2FontSize}px; }` : '',
    heading3FontSize !== undefined ? `.mly-body h3 { font-size: ${heading3FontSize}px; }` : '',
    imageRadius !== undefined ? `.mly-body img { border-radius: ${imageRadius}px; }` : '',
    imageCaptionFontSize !== undefined ? `.mly-body .mly-image-caption,.mly-body figcaption { font-size: ${imageCaptionFontSize}px; }` : '',
    heading2Variant === 'accent-bar' ? `.mly-body h2 { border-left: 4px solid ${accent}; border-bottom: 0; border-radius: 0; padding: 0 0 0 10px; background: transparent; }` : '',
    heading2Variant === 'underline' ? `.mly-body h2 { border-left: 0; border-bottom: 2px solid ${accent}; border-radius: 0; padding: 0 0 8px; background: transparent; }` : '',
    heading2Variant === 'filled' ? `.mly-body h2 { border-left: 0; border-bottom: 0; border-radius: 6px; padding: 8px 14px; background: ${tintHex(accent)}; }` : '',
    quoteVariant === 'bar' ? `.mly-body blockquote { border-left: 4px solid ${accent}; border-radius: 0 6px 6px 0; background: #f7f8fa; padding: 12px 16px; }` : '',
    quoteVariant === 'card' ? `.mly-body blockquote { border-left: 0; border-radius: 8px; background: #f5f6f7; padding: 14px 16px; }` : '',
    quoteVariant === 'plain' ? `.mly-body blockquote { border-left: 0; border-radius: 0; background: transparent; padding: 4px 12px; color: #666666; }` : '',
    config.calloutVariant === 'outline' ? `.mly-body .mly-callout { background: #ffffff; border: 1px solid ${accent}; border-radius: 6px; }` : '',
    config.calloutVariant === 'tinted' ? `.mly-body .mly-callout { background: ${calloutSurface}; border: 0; border-left: 3px solid ${accent}; border-radius: 0 6px 6px 0; }` : '',
    themeId === 'goose-paper' ? '' : `.mly-body .mly-callout .mly-callout-tag { ${tagStyle} font-size: 12px; line-height: 1.65; text-indent: 0; margin: 0 0 8px; }`,
    accentColor ? `.mly-body h2,.mly-body blockquote,.mly-body .mly-lead,.mly-body .mly-callout,.mly-body .mly-brand-header { border-left-color: ${accent}; }.mly-body .mly-hero { border-top-color: ${accent}; border-bottom-color: ${accent}; }` : '',
    accentColor || emphasis !== accent ? `.mly-body strong,.mly-body em,.mly-body a,.mly-body sup,.mly-body .mly-secnum { color: ${emphasis}; }` : '',
    // 只在明确换色或原配色不达标时重配表头，保留「AI 科普」等浅底深字设计。
    accentColor || solid !== accent ? `.mly-body th { background: ${solid}; background-color: ${solid}; border-color: ${solid}; color: #ffffff; }` : '',
    '.mly-body th strong,.mly-body th em,.mly-body th a,.mly-body th sup { color: inherit; }',
    textColor ? `.mly-body,.mly-body p,.mly-body h2,.mly-body h3,.mly-body h4 { color: ${textColor}; }` : '',
    customCss?.trim() ?? ''
  ].filter(Boolean).join('\n')
  return `${getLayoutTheme(themeId).css}\n${overrides}`
}

/** 保留原色相，必要时以 1% 的步长向松烟正文色靠拢，给 4.5:1 留出舍入余量。 */
function readableInk(hex: string, surface: string): string {
  const normalized = hex.length === 4 ? `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}` : hex
  if (contrastRatio(normalized, surface) >= 4.6) return normalized
  const channels = [1, 3, 5].map(offset => Number.parseInt(normalized.slice(offset, offset + 2), 16))
  const ink = [34, 43, 38]
  for (let percentage = 1; percentage < 100; percentage++) {
    const adjusted = '#' + channels.map((channel, i) => Math.round(channel + (ink[i] - channel) * percentage / 100).toString(16).padStart(2, '0')).join('')
    if (contrastRatio(adjusted, surface) >= 4.6) return adjusted
  }
  return '#222b26'
}

function tintHex(hex: string): string {
  const normalized = hex.length === 4 ? `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}` : hex
  const channels = [1, 3, 5].map((offset) => Number.parseInt(normalized.slice(offset, offset + 2), 16))
  return `#${channels.map((channel) => Math.round(channel + (255 - channel) * 0.9).toString(16).padStart(2, '0')).join('')}`
}

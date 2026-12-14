import type { ArticleGenre, LayoutThemeInfo } from '../../../../shared/contracts'
import { isRecentlyUsedTheme } from '../../../../shared/creation-state'
import { Select } from '../Select'

/** 文章类型的中文名。用于把主题的 suitedFor（英文 id）显示为可读文字 */
const genreLabels: Record<ArticleGenre, string> = {
  tutorial: '教程攻略',
  analysis: '深度分析',
  narrative: '叙事随笔',
  professional: '专业科技',
  listicle: '清单盘点'
}

/** 设计台和单篇排版共用一个入口。主题选择直接驱动当前稿件或校样，不再并列放占位画廊。 */
export function LayoutThemePicker({ themes, value, onChange, disabled, recent = [], label }: {
  themes: LayoutThemeInfo[]
  value: string
  onChange: (themeId: string) => void
  disabled: boolean
  recent?: Array<string | undefined | null>
  label: string
}): React.JSX.Element {
  return <Select value={value} onChange={onChange} ariaLabel={label} disabled={disabled} searchable detailed="stacked"
    options={[
      ...(value === 'custom' ? [{ value: 'custom', label: '已有高级 CSS 主题' }] : []),
      ...themes.map(theme => ({
        value: theme.id,
        label: theme.name,
        keywords: theme.personality,
        hint: [isRecentlyUsedTheme(recent, theme.id) ? '最近使用' : '', theme.description, theme.suitedFor.map(g => genreLabels[g]).join('、')].filter(Boolean).join(' · '),
        swatch: theme.accent
      }))
    ]} />
}

import type { AccountLayoutTemplate, AccountLayoutVersion, LayoutThemeInfo } from '../../../../shared/contracts'
import { GOOSE_PALETTE, LEMON_PALETTE, normalizeStyleConfig, sameStyleConfig } from '../../../../shared/layout-config'
import { Select } from '../Select'

export type TemplateSettings = Pick<AccountLayoutVersion, 'themeId' | 'customCss' | 'styleConfig'>
type Choice = TemplateSettings & { value: string; label: string; hint?: string; keywords?: string; swatch?: string; savedId?: string }

export function matchesTemplate(a: TemplateSettings, b: TemplateSettings): boolean {
  return a.themeId === b.themeId && (a.customCss ?? '') === (b.customCss ?? '') && sameStyleConfig(a.styleConfig, b.styleConfig)
}

/** 切换内置模板只保留账号文案和内容顺序，不能把上一套字号、颜色和 CSS 带过来。 */
export function templateChoices(themes: LayoutThemeInfo[], active: AccountLayoutVersion | null, saved: AccountLayoutTemplate[]): Choice[] {
  const { brandHeaderText, brandFooterText, showTitleInBody, sectionOrder } = active?.styleConfig ?? {}
  const identity = normalizeStyleConfig({ brandHeaderText, brandFooterText, showTitleInBody, sectionOrder })
  const builtins: Choice[] = themes.map(theme => ({
    value: 'builtin:' + theme.id, label: theme.name, themeId: theme.id, styleConfig: identity,
    swatch: theme.id === 'goose-paper' ? GOOSE_PALETTE.mark : theme.id === 'lemon-lab' ? LEMON_PALETTE.avocado : theme.accent,
    keywords: theme.description + ' ' + theme.personality
  }))
  const options: Choice[] = saved.map(item => ({
    value: 'saved:' + item.id, label: item.name, savedId: item.id, themeId: item.themeId,
    styleConfig: item.styleConfig, customCss: item.customCss, hint: '账号模板',
    swatch: item.styleConfig.accentColor ?? builtins.find(b => b.themeId === item.themeId)?.swatch
  }))
  // 账号默认有自己的历史快照。与纯内置样式相同则合并成一项，不把同一模板列两遍。
  if (active) {
    const match = options.find(item => matchesTemplate(item, active)) ?? builtins.find(item => matchesTemplate(item, active))
    if (match) match.hint = '账号默认'
    else options.unshift({
      value: 'account-default', label: '账号默认', hint: themes.find(theme => theme.id === active.themeId)?.name, themeId: active.themeId, styleConfig: active.styleConfig,
      customCss: active.customCss, swatch: active.styleConfig.accentColor ?? builtins.find(b => b.themeId === active.themeId)?.swatch
    })
  }
  return [...options, ...builtins]
}

/** 普通用户只选择成品模板。下拉不展示组件、样式参数或配方。 */
export function LayoutTemplatePicker({ themes, active, saved, current, savedId, onChange, disabled, label = '排版模板' }: {
  themes: LayoutThemeInfo[]
  active: AccountLayoutVersion | null
  saved: AccountLayoutTemplate[]
  current: TemplateSettings
  savedId?: string
  onChange(choice: Choice): void
  disabled: boolean
  label?: string
}): React.JSX.Element {
  const choices = templateChoices(themes, active, saved)
  const selected = savedId ? choices.find(item => item.savedId === savedId)
    : choices.find(item => item.hint === '账号默认' && matchesTemplate(item, current))
      ?? choices.find(item => !item.savedId && matchesTemplate(item, current))
  return <Select searchable detailed value={selected?.value ?? ''} disabled={disabled || !choices.length} ariaLabel={label}
    placeholder={themes.find(theme => theme.id === current.themeId)?.name}
    options={choices} onChange={value => {
      const item = choices.find(choice => choice.value === value)
      if (item) onChange(item)
    }} />
}

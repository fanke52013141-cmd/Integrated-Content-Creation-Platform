import type { ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'

interface PageHeaderProps {
  title: ReactNode
  leading?: ReactNode
  actions?: ReactNode
  tabs?: ReactNode
  secondaryActions?: ReactNode
}

export function PageHeader({ title, leading, actions, tabs, secondaryActions }: PageHeaderProps): React.JSX.Element {
  return (
    <header className={tabs ? "page-intro page-intro-with-tabs" : "page-intro"}>
      <div>
        {leading}
        <h1>{title}</h1>
      </div>
      {actions && <div className="page-intro-actions">{actions}</div>}
      {tabs && (
        <div className="page-intro-views">
          {tabs}
          {secondaryActions && <div className="page-intro-actions page-intro-secondary-actions">{secondaryActions}</div>}
        </div>
      )}
    </header>
  )
}

interface NextStepBarProps {
  text: string
  actionLabel: string
  onAction(): void
  icon?: ReactNode
}

/** 「下一步」引导条：完成当前阶段后给出明确的去向下一步 */
export function NextStepBar({ text, actionLabel, onAction, icon }: NextStepBarProps): React.JSX.Element {
  return (
    <div className="next-step-bar">
      <span className="next-step-text">{text}</span>
      <button className="button primary compact" onClick={onAction}>
        {icon}
        {actionLabel}
        <ChevronRight size={16} />
      </button>
    </div>
  )
}

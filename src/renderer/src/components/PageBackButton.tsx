import { ArrowLeft } from 'lucide-react'

export function PageBackButton({ label, onClick, disabled }: {
  label: string
  onClick: () => void
  disabled?: boolean
}): React.JSX.Element {
  return (
    <button type="button" className="button secondary page-back-button" disabled={disabled} onClick={onClick}>
      <ArrowLeft size={16} aria-hidden="true" />
      {label}
    </button>
  )
}

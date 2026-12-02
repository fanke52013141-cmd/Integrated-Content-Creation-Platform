import { ArrowLeft } from 'lucide-react'

export function PageBackButton({ label, onClick }: {
  label: string
  onClick: () => void
}): React.JSX.Element {
  return (
    <button type="button" className="button secondary page-back-button" onClick={onClick}>
      <ArrowLeft size={16} aria-hidden="true" />
      {label}
    </button>
  )
}

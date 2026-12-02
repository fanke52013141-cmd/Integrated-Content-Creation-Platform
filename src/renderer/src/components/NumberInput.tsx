import { useRef, type ComponentPropsWithoutRef } from 'react'
import { Minus, Plus } from 'lucide-react'

type NumberInputProps = Omit<ComponentPropsWithoutRef<'input'>, 'type'>

export function NumberInput(props: NumberInputProps): React.JSX.Element {
  const inputRef = useRef<HTMLInputElement>(null)
  const { disabled, readOnly, min, max, value, step } = props
  const current = value === undefined || value === '' ? undefined : Number(value)
  const inactive = disabled || readOnly || step === 'any'

  function adjust(direction: 'down' | 'up'): void {
    const input = inputRef.current
    if (!input) return

    const previous = input.value
    if (direction === 'down') input.stepDown()
    else input.stepUp()
    // Native stepping applies the input's precision and bounds. Notify React of the change.
    if (input.value !== previous) input.dispatchEvent(new Event('input', { bubbles: true }))
  }

  return (
    <span className="number-input" data-disabled={disabled || undefined}>
      <input {...props} ref={inputRef} type="number" />
      <button
        type="button"
        aria-label="减少"
        disabled={inactive || (current !== undefined && min !== undefined && current <= Number(min))}
        onClick={() => adjust('down')}
      >
        <Minus size={14} aria-hidden="true" />
      </button>
      <button
        type="button"
        aria-label="增加"
        disabled={inactive || (current !== undefined && max !== undefined && current >= Number(max))}
        onClick={() => adjust('up')}
      >
        <Plus size={14} aria-hidden="true" />
      </button>
    </span>
  )
}

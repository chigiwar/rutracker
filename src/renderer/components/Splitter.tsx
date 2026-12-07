type Props = {
  label: string
  value: number
  min: number
  max: number
  /** 1 if the pane is left of the splitter, -1 if it is right of it. */
  side: 1 | -1
  className: string
  onChange(value: number): void
}

export function Splitter({ label, value, min, max, side, className, onChange }: Props) {
  const set = (v: number) => onChange(Math.round(Math.max(min, Math.min(max, v))))
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const target = e.currentTarget
    const start = e.clientX
    e.preventDefault()
    target.focus()
    target.setPointerCapture(e.pointerId)
    target.onpointermove = (move) => set(value + (move.clientX - start) * side)
    target.onlostpointercapture = () => {
      target.onpointermove = null
    }
  }
  const onKeyDown = (e: React.KeyboardEvent) => {
    const step = e.key === 'ArrowRight' ? 16 : e.key === 'ArrowLeft' ? -16 : 0
    if (!step) return
    e.preventDefault()
    set(value + step * side)
  }
  return (
    <div
      role="separator" aria-orientation="vertical" aria-label={label} aria-valuenow={value} aria-valuemin={min} aria-valuemax={max}
      tabIndex={0} className={`splitter ${className}`} onPointerDown={onPointerDown} onKeyDown={onKeyDown}
    />
  )
}

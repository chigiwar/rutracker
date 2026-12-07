import { type ReactNode, type Ref, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'

// Chromium caps the height of an element at about 33 million pixels, which is too little for all releases.
const MAX_HEIGHT = 12_000_000
// Within this distance of either end, scroll position and content position move together.
const EXACT = 1_000_000

/** How far the content moves (`content`) and how far the scrollbar does (`scroll`). */
export type ScrollRange = { content: number; scroll: number }

export function scrollRange(contentHeight: number, viewHeight: number): ScrollRange {
  const content = Math.max(0, contentHeight - viewHeight)
  return { content, scroll: Math.min(content, MAX_HEIGHT) }
}

/** Content position for a scrollbar position. */
export function fromScroll(scroll: number, r: ScrollRange): number {
  if (r.content === r.scroll || scroll <= EXACT) return scroll
  if (scroll >= r.scroll - EXACT) return r.content - (r.scroll - scroll)
  return EXACT + ((scroll - EXACT) * (r.content - 2 * EXACT)) / (r.scroll - 2 * EXACT)
}

/** The inverse of `fromScroll`. */
export function toScroll(top: number, r: ScrollRange): number {
  if (r.content === r.scroll || top <= EXACT) return top
  if (top >= r.content - EXACT) return r.scroll - (r.content - top)
  return EXACT + ((top - EXACT) * (r.scroll - 2 * EXACT)) / (r.content - 2 * EXACT)
}

const SETTLE_MS = 120

export type ListHandle = { reveal(index: number): void }

type Props = {
  ref?: Ref<ListHandle>
  count: number
  rowHeight: number
  children(index: number): ReactNode
  /** A new value scrolls back to the top. */
  resetKey?: unknown
  /** Called with the first and last row on screen once scrolling has settled. */
  onSettle?(first: number, last: number): void
} & Omit<React.HTMLAttributes<HTMLDivElement>, 'children' | 'onScroll'>

/**
 * Rows of equal height. In a list taller than MAX_HEIGHT, small scroll steps (wheel, keys) move the
 * content by the same distance, and big ones (dragging the scrollbar) move it in proportion. Once
 * scrolling stops, the scrollbar is put where it belongs.
 */
export function VirtualList({ ref, count, rowHeight, children, resetKey, onSettle, className = '', ...rest }: Props) {
  const box = useRef<HTMLDivElement>(null)
  const lastScroll = useRef(0)
  const [height, setHeight] = useState(0)
  const [position, setPosition] = useState(0)
  const latest = useRef(0) // `position` without waiting for a render
  const range = scrollRange(count * rowHeight, height)
  const top = Math.min(position, range.content)

  const setTop = (value: number) => {
    latest.current = Math.min(Math.max(0, value), range.content)
    setPosition(latest.current)
  }
  const moveTo = (value: number) => {
    setTop(value)
    box.current!.scrollTop = toScroll(latest.current, range)
    lastScroll.current = box.current!.scrollTop
  }

  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => setHeight(entry.contentRect.height))
    observer.observe(box.current!)
    setHeight(box.current!.clientHeight)
    return () => observer.disconnect()
  }, [])

  useLayoutEffect(() => moveTo(0), [resetKey])

  const onScroll = () => {
    const scroll = box.current!.scrollTop
    const step = scroll - lastScroll.current
    if (step === 0) return
    lastScroll.current = scroll
    const scaled = range.content !== range.scroll
    setTop(scaled && Math.abs(step) < 3 * height ? latest.current + step : fromScroll(scroll, range))
  }

  const first = Math.floor(top / rowHeight)
  const last = Math.min(count - 1, Math.floor((top + height - 1) / rowHeight))

  useEffect(() => {
    const timer = setTimeout(() => {
      if (box.current && Math.abs(box.current.scrollTop - toScroll(top, range)) > 1) moveTo(top)
      if (last >= first) onSettle?.(first, last)
    }, SETTLE_MS)
    return () => clearTimeout(timer)
  }, [top, height, count, resetKey])

  useImperativeHandle(ref, () => ({
    reveal(index) {
      const start = index * rowHeight
      if (start < top) moveTo(start)
      else if (start + rowHeight > top + height) moveTo(start + rowHeight - height)
    }
  }))

  const rows: ReactNode[] = []
  for (let i = first; i <= last; i++) {
    rows.push(<div key={i} role="presentation" style={{ position: 'absolute', insetInline: 0, height: rowHeight, top: i * rowHeight - top }}>{children(i)}</div>)
  }
  return (
    <div {...rest} ref={box} className={`virtual ${className}`} onScroll={onScroll}>
      <div role="presentation" style={{ height: range.scroll + height }}>
        <div role="presentation" style={{ position: 'sticky', top: 0, height, overflow: 'hidden' }}>{rows}</div>
      </div>
    </div>
  )
}

import { useEffect, useRef, useState, type ReactNode } from "react"

/** A box with a height limit (the import preview). `overflow: hidden` clips, it does not scroll. */
const scrollsDown = (el: HTMLElement) =>
  el.scrollHeight > el.clientHeight && getComputedStyle(el).overflowY === "auto"

/**
 * A wide table or chart that scrolls sideways inside its own box. When it does
 * overflow it can be focused, so the arrow keys scroll it too (WCAG 2.1.1);
 * when everything fits it is not a stop on the way through the page.
 */
export function ScrollX({
  label,
  className = "",
  children,
}: {
  /** Names the region for a screen reader, e.g. "ตารางผลการเรียน". */
  label: string
  className?: string
  children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [overflows, setOverflows] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el || !("ResizeObserver" in globalThis)) return
    const measure = () => setOverflows(el.scrollWidth > el.clientWidth || scrollsDown(el))
    const seen = new ResizeObserver(measure)
    seen.observe(el)
    // The content can grow without the box changing: a longer name, one more column.
    for (const child of el.children) seen.observe(child)
    measure()
    return () => seen.disconnect()
  }, [])
  return (
    <div
      ref={ref}
      className={`scroll-x ${className}`.trim()}
      {...(overflows ? { role: "region", "aria-label": label, tabIndex: 0 } : {})}
    >
      {children}
    </div>
  )
}

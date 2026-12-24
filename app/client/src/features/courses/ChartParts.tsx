import type { ReactNode } from "react"
import { AXIS_TICK, ellipsize } from "./chartTheme.ts"

type Item = {
  name?: unknown
  value?: unknown
  dataKey?: unknown
  color?: string
  payload?: unknown
}
type TipProps<Row> = {
  /** From recharts: spread the props `content` receives. */
  active?: boolean
  payload?: readonly Item[]
  title: (row: Row) => ReactNode
  /** One line per series, e.g. "ผ่าน 12 คน". */
  line: (value: number, key: string) => ReactNode
}

/** The one tooltip of the overview charts: popover colours, a dot in each series' colour. */
export function ChartTip<Row>({ active, payload, title, line }: TipProps<Row>) {
  if (!active || !payload?.length) return null
  return (
    <div className="chart-tip">
      <div className="font-medium">{title(payload[0]!.payload as Row)}</div>
      {payload.map((p) => (
        <div key={String(p.dataKey)} className="chart-key mt-1">
          <i style={{ background: p.color }} />
          {line(Number(p.value), String(p.dataKey))}
        </div>
      ))}
    </div>
  )
}

/** What each colour means, readable without hovering. */
export function ChartLegend({ items }: { items: readonly { label: string; color: string }[] }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 px-4 pt-3 text-[13px] text-ink2">
      {items.map((x) => (
        <li key={x.label} className="chart-key">
          <i style={{ background: x.color }} />
          {x.label}
        </li>
      ))}
    </ul>
  )
}

type TickProps = {
  x?: number | string
  y?: number | string
  payload?: { value: string }
  max: number
}

/** A category label on one line, cut with "…"; the full name is its native tooltip. */
export function NameTick({ x, y, payload, max }: TickProps) {
  const name = payload?.value ?? ""
  return (
    <text x={x} y={y} dy="0.35em" textAnchor="end" {...AXIS_TICK}>
      <title>{name}</title>
      {ellipsize(name, max)}
    </text>
  )
}

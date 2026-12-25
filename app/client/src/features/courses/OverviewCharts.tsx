import {
  Bar,
  BarChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts"
import { ChartHead, Hollow } from "../../components/page/Blocks.tsx"
import { ScrollX } from "../../components/page/ScrollX.tsx"
import { TONE } from "../../components/ui/tone.ts"
import { n2 } from "../clos/useClos.ts"
import type { CourseSummary } from "../dashboard/dashboard.types.ts"
import { ChartLegend, ChartTip, NameTick } from "./ChartParts.tsx"
import { AXIS_LINE, AXIS_TICK, GRID, HOVER_BAND } from "./chartTheme.ts"

/** The three parts of an activity's bar, in drawing order: legend, tooltip and bars read this. */
const PARTS = [
  { key: "pass", label: "ผ่าน", color: TONE.ok.bar },
  { key: "fail", label: "ไม่ผ่าน", color: TONE.bad.bar },
  { key: "none", label: "ยังไม่มีคะแนน", color: TONE.nil.bar },
] as const
const NAME_WIDTH = 200
/** Characters of 12px text that fit NAME_WIDTH. */
const NAME_CHARS = 28

/** Pass / fail / no score per activity, and the spread of the class's totals against the pass mark. */
export function OverviewCharts({ summary }: { summary: CourseSummary }) {
  const { passCriteria, totals } = summary.course
  const acts = summary.activities.map((x) => ({
    name: x.name,
    pass: x.passCount,
    fail: x.failCount,
    none: x.missingCount,
    avg: x.averagePercent,
  }))
  // FR-88: the bins come from the server (lib/attainment.ts distribution), not counted here.
  const bins = summary.course.distribution.map((b) => ({
    // Each bin holds [from, to); the last one also holds 100.
    range: b.to === 100 ? `${b.from}–100` : `${b.from}–<${b.to}`,
    from: b.from,
    n: b.count,
  }))
  return (
    <div className="mb-4 grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <div className="card overflow-hidden">
        <ChartHead
          title="ผ่าน / ไม่ผ่านในแต่ละกิจกรรม"
          sub="นับเป็นจำนวนคน · คะแนนเฉลี่ยของกิจกรรมอยู่ใน tooltip"
          help="เกณฑ์ผ่านของกิจกรรมใช้ดูภาพรวมเท่านั้น ไม่มีผลต่อการตัดสิน CLO"
        />
        <ChartLegend items={PARTS} />
        <ScrollX label="กราฟผ่าน / ไม่ผ่านในแต่ละกิจกรรม">
          <div
            className="min-w-[560px] p-3"
            style={{ height: Math.max(180, acts.length * 38 + 40) }}
          >
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={acts} layout="vertical" margin={{ left: 8, right: 16 }}>
                <CartesianGrid horizontal={false} {...GRID} />
                {/* dataMax: a full bar is the whole class, so its length can be read as a share. */}
                <XAxis
                  type="number"
                  domain={[0, "dataMax"]}
                  allowDecimals={false}
                  tick={AXIS_TICK}
                  axisLine={AXIS_LINE}
                  tickLine={AXIS_LINE}
                />
                <YAxis
                  type="category"
                  dataKey="name"
                  width={NAME_WIDTH}
                  interval={0}
                  tick={<NameTick max={NAME_CHARS} />}
                  axisLine={AXIS_LINE}
                  tickLine={false}
                />
                <Tooltip
                  cursor={HOVER_BAND}
                  content={(p) => (
                    <ChartTip<(typeof acts)[number]>
                      active={p.active}
                      payload={p.payload}
                      title={(x) => `${x.name}${x.avg === null ? "" : ` · เฉลี่ย ${n2(x.avg)}%`}`}
                      line={(v, key) => `${PARTS.find((x) => x.key === key)?.label ?? ""} ${v} คน`}
                    />
                  )}
                />
                {PARTS.map((x) => (
                  <Bar key={x.key} dataKey={x.key} stackId="a" fill={x.color} />
                ))}
              </BarChart>
            </ResponsiveContainer>
          </div>
        </ScrollX>
      </div>
      <div className="card overflow-hidden">
        <ChartHead
          title="การกระจายคะแนนรวม (คน)"
          sub={`เส้นประ = เกณฑ์ผ่านรายวิชา ${n2(passCriteria)}%`}
          help="นับเฉพาะคนที่คะแนนครบ — คะแนนที่ขาดไม่ใช่ 0"
        />
        <div className="p-3" style={{ height: 260 }}>
          {totals.length === 0 ? (
            <Hollow>ยังไม่มีคนที่คะแนนครบ</Hollow>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={bins}>
                <CartesianGrid vertical={false} {...GRID} />
                <XAxis dataKey="from" tick={AXIS_TICK} axisLine={AXIS_LINE} tickLine={AXIS_LINE} />
                <YAxis
                  allowDecimals={false}
                  tick={AXIS_TICK}
                  axisLine={AXIS_LINE}
                  tickLine={AXIS_LINE}
                />
                <Tooltip
                  cursor={HOVER_BAND}
                  content={(p) => (
                    <ChartTip<(typeof bins)[number]>
                      active={p.active}
                      payload={p.payload}
                      title={(x) => `${x.range}%`}
                      line={(v) => `${v} คน`}
                    />
                  )}
                />
                <ReferenceLine
                  x={Math.min(90, Math.floor(passCriteria / 10) * 10)}
                  stroke={TONE.bad.tx}
                  strokeDasharray="4 3"
                />
                <Bar dataKey="n" fill={TONE.info.bar} />
              </BarChart>
            </ResponsiveContainer>
          )}
        </div>
      </div>
    </div>
  )
}

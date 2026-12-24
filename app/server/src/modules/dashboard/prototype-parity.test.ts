/**
 * ST-UI-8 (#33): every number the overview and the results pages show equals the
 * prototype's on the same data. The prototype's own seed and `derive()` are read
 * out of docs/index-q/index-q.html and run here, so neither side is retyped.
 */
import { readFileSync } from "node:fs"
import { beforeAll, describe, expect, it } from "vitest"
import type { CourseData } from "../../lib/attainment.js"
import type {
  CourseDataRepository,
  CourseSnapshot,
} from "../../repositories/course-data.repository.js"
import { DashboardService } from "./dashboard.service.js"

type Row = Record<string, unknown> & { id: string }
type ProtoScore = { pct: number | null; complete: boolean }
type ProtoRaw = { earned: number; maxScored: number; maxAll: number; linked: number }
type ProtoStudent = {
  student: { id: string; studentCode: string }
  total: { pct: number | null; complete: boolean; covered: number }
  clo: Record<string, ProtoScore & { obj: Record<string, ProtoScore> }>
  cloRaw: Record<string, ProtoRaw>
  passCourse: boolean | null
  passNow: boolean | null
  atRisk: boolean
  atRiskIfZero: boolean
}
type Derived = {
  locked: boolean
  roster: Row[]
  rows: ProtoStudent[]
  attain: {
    clo: Row
    n: number
    pass: number
    risk: number
    pending: number
    partial: number
    share: number | null
  }[]
  cloRawMax: (cloId: string) => number
}
type ActStat = { a: Row; n: number; pass: number; avg: number | null }
type Proto = {
  db: Record<
    | "course"
    | "clo"
    | "behavioralObjective"
    | "activity"
    | "assessmentCriteria"
    | "student"
    | "score",
    Row[]
  >
  derive: (courseId: string) => Derived
  actStats: (d: Derived) => ActStat[]
}

const html = readFileSync(
  new URL("../../../../../docs/index-q/index-q.html", import.meta.url),
  "utf-8",
)

/** The text from `from` up to the end of the top-level block that starts at `block`. */
function sourceBetween(from: string, block: string) {
  const start = html.indexOf(from)
  const at = html.indexOf(block, start)
  const end = html.indexOf("\n}\n", at)
  if (start < 0 || at < 0 || end < 0) throw new Error(`index-q.html has no "${from}" … "${block}"`)
  return html.slice(start, end + 3)
}

function loadPrototype(): Proto {
  const source =
    sourceBetween("const BLOOM_TH = {", "function derive(courseId){") +
    sourceBetween("function actStats(d){", "function actStats(d){")
  // The repository's own file, not user input. A fresh function scope keeps its globals in here.
  return new Function(`${source}\nreturn { db, derive, actStats }`)() as Proto
}

/** The prototype's rows of one course, in the shape the repository returns from Postgres. */
function snapshot(db: Proto["db"], courseId: string): CourseSnapshot {
  const of = (rows: Row[]) => rows.filter((r) => r.courseId === courseId)
  const clos = of(db.clo).sort((a, b) => Number(a.number) - Number(b.number))
  const activities = of(db.activity).sort((a, b) => Number(a.order) - Number(b.order))
  const students = of(db.student).map((s) => ({ ...s, status: s.status ?? "ENROLLED" }))
  const cloIds = new Set(clos.map((c) => c.id))
  const objectives = db.behavioralObjective.filter((o) => cloIds.has(String(o.cloId)))
  const objectiveIds = new Set(objectives.map((o) => o.id))
  const activityIds = new Set(activities.map((a) => a.id))
  const data = {
    course: db.course.find((c) => c.id === courseId),
    clos,
    objectives,
    activities,
    cells: db.assessmentCriteria.filter(
      (c) => activityIds.has(String(c.activityId)) && objectiveIds.has(String(c.objectiveId)),
    ),
    students,
    scores: db.score
      .filter((s) => activityIds.has(String(s.activityId)))
      .map((s) => ({ ...s, status: s.status ?? "SCORED" })),
  } as unknown as CourseData
  return {
    course: data.course,
    data,
    bands: [],
    grades: [],
    plans: [],
    passMarks: new Map(activities.map((a) => [a.id, Number(a.passMark)])),
  } as unknown as CourseSnapshot
}

const r2 = (v: number | null) => (v === null ? null : Math.round(v * 100) / 100)

const proto = loadPrototype()
const courseIds = proto.db.course.map((c) => c.id)

it("the prototype still has its sample courses", () => {
  expect(courseIds).toEqual(expect.arrayContaining(["c1", "c2", "c3", "c4", "c5"]))
  expect(proto.derive("c1").rows).toHaveLength(12)
})

describe.each(courseIds)("course %s: same numbers as the prototype", (id) => {
  const d = proto.derive(id)
  const service = new DashboardService({
    load: async () => snapshot(proto.db, id),
  } as unknown as CourseDataRepository)
  let summary: Awaited<ReturnType<DashboardService["summary"]>>
  let results: Awaited<ReturnType<DashboardService["classResults"]>>

  beforeAll(async () => {
    summary = await service.summary(id)
    results = await service.classResults(id)
  })

  it("overview: class numbers and CLO attainment", () => {
    const { attainment, course } = summary
    expect(attainment.meta.computable).toBe(!d.locked)
    expect(course.enrolledCount).toBe(d.roster.length)
    expect(course.completeCount).toBe(d.rows.filter((r) => r.total.complete).length)
    expect(course.passedCount).toBe(d.rows.filter((r) => r.passCourse === true).length)
    expect(attainment.data.helpCount).toBe(d.rows.filter((r) => r.atRisk).length)
    expect(
      attainment.data.clos.map((c) => ({
        id: c.cloId,
        share: c.attainment,
        pass: c.passedCount,
        n: c.evaluableCount,
        risk: c.atRiskCount,
        pending: c.notEvaluatedCount,
        rawMax: c.rawMax,
      })),
    ).toEqual(
      d.attain.map((a) => ({
        id: a.clo.id,
        share: d.locked ? null : r2(a.share), // a locked course shows no share (FR-84)
        pass: a.pass,
        n: a.n,
        risk: a.risk,
        pending: a.pending,
        rawMax: r2(d.cloRawMax(a.clo.id)),
      })),
    )
  })

  it("overview: pass and fail per activity", () => {
    expect(
      summary.activities.map((a) => ({
        id: a.activityId,
        pass: a.passCount,
        fail: a.failCount,
        avg: a.averagePercent,
      })),
    ).toEqual(
      proto.actStats(d).map((s) => ({
        id: s.a.id,
        pass: s.pass,
        fail: s.n - s.pass,
        avg: r2(s.avg),
      })),
    )
  })

  it("overview: histogram of complete totals", () => {
    const bins = new Array<number>(10).fill(0)
    for (const r of d.rows)
      if (r.total.complete) bins[Math.min(9, Math.floor(r.total.pct! / 10))]!++
    expect(summary.course.distribution.map((b) => b.count)).toEqual(bins)
  })

  it("results: percent, raw points and total of every student", () => {
    const mine = new Map(results.map((r) => [r.studentId, r]))
    expect([...mine.keys()].sort()).toEqual(d.rows.map((r) => r.student.id).sort())
    for (const r of d.rows) {
      const got = mine.get(r.student.id)!
      expect(got.totalScore, r.student.studentCode).toBe(r2(r.total.pct))
      expect(got.assessedWeight, r.student.studentCode).toBe(r2(r.total.covered))
      expect(got.coursePassed, r.student.studentCode).toBe(r.passCourse)
      for (const c of got.clos) {
        const label = `${r.student.studentCode} ${c.cloId}`
        const raw = r.cloRaw[c.cloId]!
        expect(c.score, label).toBe(r2(r.clo[c.cloId]!.pct))
        expect(c.raw && [c.raw.earned, c.raw.maxScored, c.raw.maxAll], label).toEqual(
          raw.linked === 0 ? null : [r2(raw.earned), r2(raw.maxScored), r2(raw.maxAll)],
        )
      }
      if (d.locked) continue // the app projects nothing until the course is set up (CR-05.2)
      expect(got.passNow, r.student.studentCode).toBe(r.passNow)
      expect(got.atRiskIfZero, r.student.studentCode).toBe(r.atRiskIfZero)
    }
  })

  it("student window: every objective's score", async () => {
    for (const r of d.rows) {
      const s = await service.student(id, r.student.id)
      expect(s.totalScore).toBe(r2(r.total.pct))
      for (const c of s.clos)
        for (const o of c.objectives)
          expect(o.score, `${r.student.studentCode} ${o.label}`).toBe(
            r2(r.clo[c.cloId]!.obj[o.objectiveId]!.pct),
          )
    }
  })
})

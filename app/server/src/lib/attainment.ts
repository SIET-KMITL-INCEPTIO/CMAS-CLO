/**
 * FR-88: every number the dashboard, the grading page and the exports show
 * comes from here, and only from here (SRS CR-03 … CR-10). Pure functions over
 * one course's rows, so every rule is unit-tested without a database.
 *
 * CR-07: full float precision throughout; rounding happens only on display.
 * CR-08: CLO attainment and pass/fail are criterion-referenced, always. The
 * cohort statistics of norm-referenced grading never reach them.
 */
import type {
  CloRaw,
  CloStatus,
  CourseData,
  CellIn,
  ObjectiveIn,
  StudentResult,
} from "./attainment.types.js"
import { near } from "./weights.js"

export type * from "./attainment.types.js"

/** CR-05.1: how far from the pass mark still counts as "ใกล้ผ่าน". */
export const NEAR_GAP = 10
/** Norm-referenced grading on fewer students than this warns (CR-10), it does not block. */
export const MIN_SAMPLE_SIZE = 30

/**
 * Float noise. Percents are sums of divisions, so a student exactly on a mark can
 * come out as 59.99999999999999; CR-07 keeps full precision, this only keeps the
 * noise from deciding a pass. Far below the 2 decimals anyone enters or sees.
 */
const NOISE = 1e-9
/** At or above the mark — every pass/fail comparison goes through here. */
export const atLeast = (value: number, mark: number) => value >= mark - NOISE

type Cell = { ratio: number } | { excused: true }

export function analyse(d: CourseData) {
  const counted = d.activities.filter((a) => a.weight > 0) // CR-05: weight 0 is not in any formula yet
  const activity = new Map(d.activities.map((a) => [a.id, a]))
  const cellsByObjective = new Map<string, CellIn[]>()
  for (const c of d.cells)
    cellsByObjective.set(c.objectiveId, [...(cellsByObjective.get(c.objectiveId) ?? []), c])
  const objectivesByClo = new Map<string, ObjectiveIn[]>()
  for (const o of d.objectives)
    objectivesByClo.set(o.cloId, [...(objectivesByClo.get(o.cloId) ?? []), o])
  const share = cloShares(d)
  const activitiesOfClo = new Map<string, Set<string>>()
  for (const o of d.objectives) {
    const set = activitiesOfClo.get(o.cloId) ?? new Set<string>()
    for (const c of cellsByObjective.get(o.id) ?? [])
      if ((activity.get(c.activityId)?.weight ?? 0) > 0) set.add(c.activityId)
    activitiesOfClo.set(o.cloId, set)
  }

  const scoreOf = new Map<string, Cell>()
  for (const s of d.scores) {
    const a = activity.get(s.activityId)
    if (!a) continue
    scoreOf.set(
      `${s.studentId}|${s.activityId}`,
      s.status === "EXCUSED" || s.score === null
        ? { excused: true }
        : { ratio: s.score / a.maxScore },
    )
  }
  const blocked = blockers(d)

  const results: StudentResult[] = d.students.map((student) => {
    const cell = (activityId: string) => scoreOf.get(`${student.id}|${activityId}`)

    // CR-03. blankIsZero is CR-05.2's what-if only; the real numbers leave a blank out (CR-03.1).
    const scoreClos = (blankIsZero: boolean) => {
      // Layer 1 — objective score, weighted by Activity.weight × Criteria.weight.
      const objectives = new Map<string, number | null>()
      for (const o of d.objectives) {
        let num = 0
        let den = 0
        for (const c of cellsByObjective.get(o.id) ?? []) {
          const a = activity.get(c.activityId)
          const v = cell(c.activityId)
          if (!a || a.weight <= 0 || (v ? "excused" in v : !blankIsZero)) continue
          if (v && "ratio" in v) num += v.ratio * a.weight * c.weight
          den += a.weight * c.weight
        }
        objectives.set(o.id, den > 0 ? (num / den) * 100 : null)
      }

      // Layer 2 — CLO score over the objectives that have one.
      const scores = new Map<string, number | null>()
      for (const c of d.clos) {
        let num = 0
        let den = 0
        for (const o of objectivesByClo.get(c.id) ?? []) {
          const v = objectives.get(o.id)
          if (v === null || v === undefined) continue
          num += v * (o.weight ?? 0)
          den += o.weight ?? 0
        }
        scores.set(c.id, den > 0 ? num / den : null)
      }
      return { objectives, scores }
    }

    const { objectives, scores } = scoreClos(false)
    const clos = new Map<
      string,
      { score: number | null; status: CloStatus; provisional: boolean }
    >()
    for (const c of d.clos) {
      const score = scores.get(c.id) ?? null
      const status: CloStatus =
        score === null ? "NOT_EVALUATED" : atLeast(score, d.course.cloPassMark) ? "PASS" : "AT_RISK"
      const provisional =
        score !== null && [...(activitiesOfClo.get(c.id) ?? [])].some((a) => cell(a) === undefined)
      clos.set(c.id, { score, status, provisional })
    }

    // CR-03.2 — raw points. Never a percent: maxScored is only what has been assessed (FR-62).
    const raw = new Map<string, CloRaw>()
    for (const c of d.clos) {
      const r: CloRaw = { earned: 0, maxScored: 0, maxAll: 0, missing: 0, linked: 0 }
      for (const a of counted) {
        const p = share.get(`${a.id}|${c.id}`)
        const v = cell(a.id)
        if (!p || (v && "excused" in v)) continue
        r.linked++
        r.maxAll += (a.maxScore * p) / 100
        if (!v) {
          r.missing++
          continue
        }
        r.earned += (v.ratio * a.maxScore * p) / 100
        r.maxScored += (a.maxScore * p) / 100
      }
      raw.set(c.id, r)
    }

    // CR-05 — total over the activities that count for this student.
    let num = 0
    let den = 0
    let missing = 0
    let missingWeight = 0
    for (const a of counted) {
      const v = cell(a.id)
      if (!v) {
        missing++
        missingWeight += a.weight
        continue
      }
      if ("excused" in v) continue
      num += v.ratio * a.weight
      den += a.weight
    }
    const complete = missing === 0
    // Nothing scored (or everything excused) is no total at all, not a 0.
    const totalScore = den > 0 ? (num / den) * 100 : null
    const coursePassed =
      complete && totalScore !== null ? atLeast(totalScore, d.course.passCriteria) : null

    // CR-05.2 — the same totals with every blank counted as 0. Nothing blank = nothing to project.
    let passNow = coursePassed
    let atRiskIfZero: StudentResult["atRiskIfZero"] = null
    if (!complete && blocked.length === 0) {
      const failCourse = !atLeast((num / (den + missingWeight)) * 100, d.course.passCriteria)
      passNow = !failCourse
      const failingCloIds = [...scoreClos(true).scores]
        .filter(([, v]) => v !== null && !atLeast(v, d.course.cloPassMark))
        .map(([id]) => id)
      const belowNow = [...clos.values()].some((c) => c.status === "AT_RISK")
      if (!belowNow && (failCourse || failingCloIds.length > 0))
        atRiskIfZero = { failCourse, failingCloIds }
    }

    // assessedWeight (den): index-q "ประเมินแล้ว N%" beside a total that is not final yet.
    const r = { student, objectives, clos, raw, totalScore, complete, coursePassed }
    return { ...r, missing, passNow, atRiskIfZero, assessedWeight: den }
  })

  const enrolled = results.filter((r) => r.student.status === "ENROLLED") // R2: withdrawn leave every denominator

  return { results, enrolled, blockers: blocked, counted }
}

/** `activityId|cloId` → the % of the activity that measures the CLO (Σ of its cells on the CLO's objectives). */
function cloShares(d: CourseData) {
  const cloOf = new Map(d.objectives.map((o) => [o.id, o.cloId]))
  const out = new Map<string, number>()
  for (const c of d.cells) {
    const clo = cloOf.get(c.objectiveId)
    if (!clo) continue
    const key = `${c.activityId}|${clo}`
    out.set(key, (out.get(key) ?? 0) + c.weight)
  }
  return out
}

/** CR-03.2 — a CLO's full raw marks over every counted activity: the column header of the raw table. */
export function cloRawMax(d: CourseData) {
  const share = cloShares(d)
  return new Map(
    d.clos.map((c) => [
      c.id,
      d.activities
        .filter((a) => a.weight > 0)
        .reduce((t, a) => t + (a.maxScore * (share.get(`${a.id}|${c.id}`) ?? 0)) / 100, 0),
    ]),
  )
}

/**
 * G2 — pass/fail per activity against its own pass mark, over enrolled students.
 * Reported only: an activity's pass mark never decides a CLO (CR-03).
 * `passScores` is the mark as the instructor typed it and decides when present: the
 * stored percent is rounded to 2 decimals, so 5 of 7 (71.43%) would fail its own mark.
 */
export function activityStats(
  d: CourseData,
  a: ReturnType<typeof analyse>,
  passMarks: Map<string, number>,
  passScores: Map<string, number | null> = new Map(),
) {
  const enrolled = new Set(a.enrolled.map((r) => r.student.id))
  return d.activities.map((x) => {
    const rows = d.scores.filter((s) => s.activityId === x.id && enrolled.has(s.studentId))
    const scores = rows
      .filter((s) => s.status !== "EXCUSED" && s.score !== null)
      .map((s) => s.score!)
    const percents = scores.map((s) => (s / x.maxScore) * 100)
    const passMark = passMarks.get(x.id) ?? 50
    const passScore = passScores.get(x.id) ?? (passMark * x.maxScore) / 100
    const passCount = scores.filter((s) => atLeast(s, passScore)).length
    return {
      activityId: x.id,
      name: x.name,
      passMark,
      passCount,
      failCount: scores.length - passCount,
      // CR-05.1: excused is not "missing".
      missingCount: enrolled.size - rows.length,
      averagePercent: percents.length
        ? percents.reduce((t, v) => t + v, 0) / percents.length
        : null,
    }
  })
}

/**
 * G2 — totals in ten 10-point bins (the prototype's histogram); 100 falls in the last bin.
 * Only complete totals (FR-84): a total over half the activities is not where a student sits.
 */
export function distribution(a: ReturnType<typeof analyse>) {
  const bins = Array.from({ length: 10 }, (_, i) => ({
    from: i * 10,
    to: i === 9 ? 100 : i * 10 + 10,
    count: 0,
  }))
  for (const r of a.enrolled)
    if (r.complete && r.totalScore !== null)
      bins[Math.min(9, Math.max(0, Math.floor(r.totalScore / 10)))]!.count++
  return bins
}

/** FR-84: why the course's numbers cannot be trusted yet. Empty = computable. */
export function blockers(d: CourseData): string[] {
  const out: string[] = []
  if (d.activities.length === 0) out.push("ยังไม่มีกิจกรรม")
  const total = d.activities.reduce((s, a) => s + a.weight, 0)
  if (d.activities.length && !near(total, 100))
    out.push(`สัดส่วนกิจกรรมรวม ${round(total)}% ยังไม่เป็น 100%`)
  for (const a of d.activities.filter((x) => x.weight > 0)) {
    const sum = d.cells.filter((c) => c.activityId === a.id).reduce((s, c) => s + c.weight, 0)
    if (!near(sum, 100)) out.push(`${a.name}: ผูกจุดประสงค์รวม ${round(sum)}% ยังไม่เป็น 100%`)
  }
  for (const c of d.clos) {
    const objs = d.objectives.filter((o) => o.cloId === c.id)
    if (objs.length === 0) out.push(`CLO ${c.number}: ยังไม่มีจุดประสงค์`)
    else if (
      !near(
        objs.reduce((s, o) => s + (o.weight ?? 0), 0),
        100,
      )
    ) {
      out.push(`CLO ${c.number}: น้ำหนักจุดประสงค์รวมยังไม่เป็น 100%`)
    }
  }
  if (d.clos.length === 0) out.push("ยังไม่มี CLO")
  return out
}

/** CR-04 per CLO, over enrolled students with a score for it. */
export function cloAttainment(d: CourseData, a: ReturnType<typeof analyse>) {
  const computable = a.blockers.length === 0
  return d.clos.map((c) => {
    const rows = a.enrolled.map((r) => r.clos.get(c.id)!)
    const evaluable = rows.filter((r) => r.status !== "NOT_EVALUATED")
    const passed = evaluable.filter((r) => r.status === "PASS").length
    const target = c.classTarget ?? d.course.classTarget
    // FR-84: not enough data is null with a reason, never a 0 that reads as "everyone failed".
    const attainment = computable && evaluable.length > 0 ? (passed / evaluable.length) * 100 : null
    return {
      cloId: c.id,
      number: c.number,
      description: c.description,
      target,
      attainment,
      status:
        attainment === null
          ? "NOT_EVALUATED"
          : atLeast(attainment, target)
            ? "ACHIEVED"
            : "NOT_ACHIEVED",
      passedCount: passed,
      evaluableCount: evaluable.length,
      atRiskCount: evaluable.length - passed,
      notEvaluatedCount: rows.length - evaluable.length,
      provisionalCount: rows.filter((r) => r.provisional).length,
    }
  })
}

// ── grading (CR-09, CR-10, CR-06) ──

export type BandIn = { grade: string; minValue: number }

/** The band with the highest minValue at or below `value` (bands in any order). */
export function bandFor(bands: BandIn[], value: number): string | null {
  const sorted = [...bands].sort((x, y) => y.minValue - x.minValue)
  return sorted.find((b) => atLeast(value, b.minValue))?.grade ?? null
}

export type GradeComputation = {
  stats: { n: number; mean: number | null; sd: number | null }
  /** studentId → { totalPercent, grade } for every enrolled student whose scores are complete. */
  grades: Map<string, { totalPercent: number; grade: string; t: number | null }>
  /** Why the course cannot be graded now (422 on run); empty = it can. */
  refusals: string[]
  warnings: string[]
}

export function computeGrades(
  d: CourseData,
  a: ReturnType<typeof analyse>,
  bands: BandIn[],
): GradeComputation {
  const complete = a.enrolled.filter((r) => r.complete && r.totalScore !== null)
  const totals = complete.map((r) => r.totalScore!)
  const n = totals.length
  const mean = n ? totals.reduce((s, x) => s + x, 0) / n : null
  // CR-10: population SD — divide by n, never n − 1.
  const spread =
    n && mean !== null ? Math.sqrt(totals.reduce((s, x) => s + (x - mean) ** 2, 0) / n) : null
  // Equal totals can leave a spread of ~1e-14, which would be divided by and hand out grades.
  const sd = spread !== null && spread < NOISE ? 0 : spread

  const refusals: string[] = []
  const warnings: string[] = []
  const total = d.activities.reduce((s, x) => s + x.weight, 0)
  if (!near(total, 100))
    refusals.push(`สัดส่วนกิจกรรมรวม ${round(total)}% ต้องเป็น 100% ก่อนตัดเกรด`)
  const norm = d.course.gradeMethod === "NORM_REFERENCED"
  if (norm && n < 2) refusals.push("ตัดเกรดอิงกลุ่มต้องมีนักศึกษาที่คะแนนครบอย่างน้อย 2 คน")
  if (norm && n >= 2 && (sd ?? 0) === 0)
    refusals.push("คะแนนทุกคนเท่ากัน (SD = 0) — ใช้การตัดเกรดอิงเกณฑ์แทน")
  if (norm && n >= 2 && n < MIN_SAMPLE_SIZE)
    warnings.push(
      `อิงกลุ่มกับนักศึกษา ${n} คน (น้อยกว่า ${MIN_SAMPLE_SIZE}) ผลทางสถิติมีความหมายน้อย`,
    )
  const incomplete = a.enrolled.length - n
  if (incomplete > 0) warnings.push(`นักศึกษา ${incomplete} คนคะแนนยังไม่ครบ จะยังไม่ได้เกรด`)

  const grades = new Map<string, { totalPercent: number; grade: string; t: number | null }>()
  for (const r of complete) {
    const totalPercent = r.totalScore!
    let grade: string | null
    let t: number | null = null
    if (d.course.gradeScale === "PASS_FAIL") {
      grade = atLeast(totalPercent, d.course.passCriteria) ? "S" : "U" // CR-06
    } else if (norm) {
      if (!sd) continue
      t = 50 + (10 * (totalPercent - mean!)) / sd
      grade = bandFor(bands, t)
    } else {
      grade = bandFor(bands, totalPercent)
    }
    if (grade) grades.set(r.student.id, { totalPercent, grade, t })
  }
  return { stats: { n, mean, sd }, grades, refusals, warnings }
}

export const round = (n: number) => Math.round(n * 100) / 100

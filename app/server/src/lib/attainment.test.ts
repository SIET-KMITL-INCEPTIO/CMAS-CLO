import { describe, expect, it } from "vitest"
import {
  activityStats,
  analyse,
  atLeast,
  bandFor,
  blockers,
  cloAttainment,
  cloRawMax,
  computeGrades,
  distribution,
  type CourseData,
} from "./attainment.js"

const LADDER = [
  { grade: "A", minValue: 80 },
  { grade: "B", minValue: 70 },
  { grade: "C", minValue: 60 },
  { grade: "D", minValue: 50 },
  { grade: "F", minValue: 0 },
]

/** One CLO, one objective, two activities A1 (weight 30) and A2 (weight 70), both fully on the objective. */
function course(scores: CourseData["scores"], extra: Partial<CourseData> = {}): CourseData {
  return {
    course: {
      cloPassMark: 60,
      classTarget: 100,
      passCriteria: 50,
      gradeScale: "LETTER",
      gradeMethod: "CRITERION_REFERENCED",
    },
    clos: [{ id: "c1", number: 1, description: "", classTarget: null }],
    objectives: [{ id: "o1", cloId: "c1", number: 1, weight: 100 }],
    activities: [
      { id: "a1", name: "A1", weight: 30, maxScore: 10 },
      { id: "a2", name: "A2", weight: 70, maxScore: 50 },
    ],
    cells: [
      { activityId: "a1", objectiveId: "o1", weight: 100 },
      { activityId: "a2", objectiveId: "o1", weight: 100 },
    ],
    students: [
      { id: "s1", studentCode: "1", name: "one", status: "ENROLLED" },
      { id: "s2", studentCode: "2", name: "two", status: "ENROLLED" },
    ],
    scores,
    ...extra,
  }
}

describe("CR-03 — weighted by Activity.weight (OI-10)", () => {
  it("A1 (30, 100%) + A2 (70, 0%) is 30%, not 50%", () => {
    const d = course([
      { studentId: "s1", activityId: "a1", score: 10, status: "SCORED" },
      { studentId: "s1", activityId: "a2", score: 0, status: "SCORED" },
    ])
    const r = analyse(d).results[0]!
    expect(r.clos.get("c1")!.score).toBeCloseTo(30, 10)
    expect(r.totalScore).toBeCloseTo(30, 10)
    expect(r.clos.get("c1")!.status).toBe("AT_RISK")
  })

  it("a student with no score is NOT_EVALUATED, never at-risk (CR-03.1)", () => {
    const a = analyse(course([]))
    expect(a.results[1]!.clos.get("c1")!.status).toBe("NOT_EVALUATED")
    expect(a.results[1]!.totalScore).toBeNull()
  })

  it("an excused activity leaves both sides of the fraction (CR-05.1)", () => {
    const r = analyse(
      course([
        { studentId: "s1", activityId: "a1", score: null, status: "EXCUSED" },
        { studentId: "s1", activityId: "a2", score: 40, status: "SCORED" },
      ]),
    ).results[0]!
    expect(r.totalScore).toBeCloseTo(80, 10)
    expect(r.complete).toBe(true)
    expect(r.coursePassed).toBe(true)
  })

  it("marks a CLO score provisional while some of its activities are missing", () => {
    const r = analyse(course([{ studentId: "s1", activityId: "a1", score: 10, status: "SCORED" }]))
      .results[0]!
    expect(r.clos.get("c1")).toMatchObject({ score: 100, status: "PASS", provisional: true })
    expect(r.complete).toBe(false)
    expect(r.coursePassed).toBeNull() // FR-62: not "ไม่ผ่าน" until complete
  })
})

/** A1 (weight 30, full 10) and A2 (weight 70, full 50) · course pass 50 · CLO pass 60. */
describe("CR-05.2 — passNow counts a blank as 0", () => {
  const a1 = (score: number) =>
    ({ studentId: "s1", activityId: "a1", score, status: "SCORED" }) as const
  const a2 = (score: number) =>
    ({ studentId: "s1", activityId: "a2", score, status: "SCORED" }) as const
  const first = (d: CourseData) => analyse(d).results[0]!

  it("passes on the scores it has, but would fail if the rest stay blank", () => {
    const r = first(course([a1(9)])) // now 90% · blank as 0 = 0.9×30 = 27%
    expect(r).toMatchObject({ totalScore: 90, coursePassed: null, passNow: false, missing: 1 })
    expect(r.atRiskIfZero).toEqual({ failCourse: true, failingCloIds: ["c1"] })
    // The real numbers are untouched (CR-03.1).
    expect(r.clos.get("c1")).toMatchObject({ score: 90, status: "PASS", provisional: true })
  })

  it("is already 'passed' when the marks in hand are enough", () => {
    const r = first(course([a2(45)])) // blank as 0 = 0.9×70 = 63%
    expect(r).toMatchObject({ coursePassed: null, passNow: true, atRiskIfZero: null })
  })

  it("passes the course now yet warns about the CLO it would drop under", () => {
    const r = first(course([a2(40)])) // 56%: course ≥ 50, CLO < 60
    expect(r.passNow).toBe(true)
    expect(r.atRiskIfZero).toEqual({ failCourse: false, failingCloIds: ["c1"] })
  })

  it("a student with no score at all is 'not passed yet', with the real total still empty", () => {
    const r = first(course([]))
    expect(r).toMatchObject({ totalScore: null, coursePassed: null, passNow: false, missing: 2 })
    expect(r.atRiskIfZero).not.toBeNull()
  })

  it("a complete student's passNow is the real verdict", () => {
    const r = first(course([a1(10), a2(50)]))
    expect(r).toMatchObject({ coursePassed: true, passNow: true, atRiskIfZero: null })
  })

  it("an excused activity is not a blank", () => {
    const r = first(
      course([{ studentId: "s1", activityId: "a1", score: null, status: "EXCUSED" }, a2(30)]),
    )
    expect(r).toMatchObject({ coursePassed: true, passNow: true, missing: 0, atRiskIfZero: null })
  })

  it("someone already below a CLO is not also listed as 'would fail'", () => {
    const r = first(course([a1(2)])) // 20% now
    expect(r.clos.get("c1")!.status).toBe("AT_RISK")
    expect(r.atRiskIfZero).toBeNull()
  })

  it("says nothing while the course is not set up (FR-84)", () => {
    const d = course([a1(9)])
    d.activities[1]!.weight = 60 // 90% in total
    expect(first(d)).toMatchObject({ passNow: null, atRiskIfZero: null })
  })
})

describe("CR-04 — attainment", () => {
  it("counts only evaluable, enrolled students", () => {
    const d = course(
      [
        { studentId: "s1", activityId: "a1", score: 10, status: "SCORED" },
        { studentId: "s1", activityId: "a2", score: 50, status: "SCORED" },
        { studentId: "s3", activityId: "a1", score: 0, status: "SCORED" },
      ],
      {
        students: [
          { id: "s1", studentCode: "1", name: "one", status: "ENROLLED" },
          { id: "s2", studentCode: "2", name: "two", status: "ENROLLED" },
          { id: "s3", studentCode: "3", name: "gone", status: "WITHDRAWN" },
        ],
      },
    )
    const [c] = cloAttainment(d, analyse(d))
    expect(c).toMatchObject({
      attainment: 100,
      passedCount: 1,
      evaluableCount: 1,
      notEvaluatedCount: 1,
    })
  })

  it("is null with a reason when the weights do not add up (FR-84)", () => {
    const d = course([{ studentId: "s1", activityId: "a1", score: 10, status: "SCORED" }])
    d.activities[1]!.weight = 60
    expect(blockers(d)).toContain("สัดส่วนกิจกรรมรวม 90% ยังไม่เป็น 100%")
    expect(cloAttainment(d, analyse(d))[0]!.attainment).toBeNull()
  })
})

describe("grading", () => {
  const full = (s: string, a1: number, a2: number): CourseData["scores"] => [
    { studentId: s, activityId: "a1", score: a1, status: "SCORED" },
    { studentId: s, activityId: "a2", score: a2, status: "SCORED" },
  ]

  it("CR-09 picks the highest band at or below the total", () => {
    expect(bandFor(LADDER, 79.99)).toBe("B")
    expect(bandFor(LADDER, 80)).toBe("A")
    const d = course([...full("s1", 10, 40), ...full("s2", 5, 25)])
    const g = computeGrades(d, analyse(d), LADDER)
    expect(g.grades.get("s1")).toMatchObject({ grade: "A", totalPercent: 86 })
    expect(g.grades.get("s2")).toMatchObject({ grade: "D", totalPercent: 50 })
  })

  it("CR-10 uses the population SD (n, not n − 1) and a linear T", () => {
    const d = course([...full("s1", 10, 40), ...full("s2", 5, 25)])
    d.course.gradeMethod = "NORM_REFERENCED"
    const T = [
      { grade: "A", minValue: 55 },
      { grade: "B", minValue: 45 },
      { grade: "F", minValue: 0 },
    ]
    const g = computeGrades(d, analyse(d), T)
    expect(g.stats).toEqual({ n: 2, mean: 68, sd: 18 }) // totals 86 and 50
    expect(g.grades.get("s1")!.t).toBeCloseTo(60, 10)
    expect(g.grades.get("s2")!.t).toBeCloseTo(40, 10)
    expect(g.grades.get("s1")!.grade).toBe("A")
  })

  it("refuses a curve when equal totals leave only float noise in the SD (#173)", () => {
    // Three equal totals of 56.3: their mean is off by one bit, so the raw SD is ~1e-14, not 0.
    const ids = ["s1", "s2", "s3"]
    const d = course(
      ids.flatMap((id) => full(id, 0.1, 40)),
      {
        students: ids.map((id) => ({ id, studentCode: id, name: id, status: "ENROLLED" as const })),
      },
    )
    d.course.gradeMethod = "NORM_REFERENCED"
    const a = analyse(d)
    const totals = a.enrolled.map((r) => r.totalScore!)
    const mean = totals.reduce((s, x) => s + x, 0) / 3
    expect(totals[0]! - mean).not.toBe(0) // the noise is really there
    const g = computeGrades(d, a, LADDER)
    expect(g.stats.sd).toBe(0)
    expect(g.refusals[0]).toContain("SD = 0")
    expect(g.grades.size).toBe(0)
  })

  it("refuses a curve with SD = 0 and fewer than 2 students (CR-10)", () => {
    const same = course([...full("s1", 10, 40), ...full("s2", 10, 40)])
    same.course.gradeMethod = "NORM_REFERENCED"
    expect(computeGrades(same, analyse(same), LADDER).refusals[0]).toContain("SD = 0")
    const one = course(full("s1", 10, 40))
    one.course.gradeMethod = "NORM_REFERENCED"
    expect(computeGrades(one, analyse(one), LADDER).refusals[0]).toContain("อย่างน้อย 2 คน")
  })

  it("PASS_FAIL issues S or U from passCriteria only (CR-06)", () => {
    const d = course([...full("s1", 10, 40), ...full("s2", 2, 10)])
    d.course.gradeScale = "PASS_FAIL"
    d.course.passCriteria = 60
    const g = computeGrades(d, analyse(d), [])
    expect(g.grades.get("s1")!.grade).toBe("S")
    expect(g.grades.get("s2")!.grade).toBe("U")
  })

  it("issues no grade to an incomplete student, and says so", () => {
    const d = course([
      ...full("s1", 10, 40),
      { studentId: "s2", activityId: "a1", score: 5, status: "SCORED" },
    ])
    const g = computeGrades(d, analyse(d), LADDER)
    expect(g.grades.has("s2")).toBe(false)
    expect(g.warnings).toContain("นักศึกษา 1 คนคะแนนยังไม่ครบ จะยังไม่ได้เกรด")
  })
})

describe("CR-03.2 — raw points per CLO (M5, the prototype's cloRaw)", () => {
  // Two CLOs: A1 (max 10) is 60% on c1 and 40% on c2; A2 (max 50) is all c1.
  const twoClos = (scores: CourseData["scores"]) =>
    course(scores, {
      clos: [
        { id: "c1", number: 1, description: "", classTarget: null },
        { id: "c2", number: 2, description: "", classTarget: null },
      ],
      objectives: [
        { id: "o1", cloId: "c1", number: 1, weight: 100 },
        { id: "o2", cloId: "c2", number: 1, weight: 100 },
      ],
      cells: [
        { activityId: "a1", objectiveId: "o1", weight: 60 },
        { activityId: "a1", objectiveId: "o2", weight: 40 },
        { activityId: "a2", objectiveId: "o1", weight: 100 },
      ],
    })

  it("splits an activity's points by the share it measures each CLO", () => {
    const d = twoClos([
      { studentId: "s1", activityId: "a1", score: 5, status: "SCORED" },
      { studentId: "s1", activityId: "a2", score: 40, status: "SCORED" },
    ])
    const r = analyse(d).results[0]!
    expect(r.raw.get("c1")).toEqual({
      earned: 43,
      maxScored: 56,
      maxAll: 56,
      missing: 0,
      linked: 2,
    })
    expect(r.raw.get("c2")).toEqual({ earned: 2, maxScored: 4, maxAll: 4, missing: 0, linked: 1 })
    expect(cloRawMax(d)).toEqual(
      new Map([
        ["c1", 56],
        ["c2", 4],
      ]),
    )
  })

  it("an unscored activity counts toward maxAll only, never as 0 earned (FR-62)", () => {
    const r = analyse(twoClos([{ studentId: "s1", activityId: "a1", score: 10, status: "SCORED" }]))
      .results[0]!
    expect(r.raw.get("c1")).toMatchObject({ earned: 6, maxScored: 6, maxAll: 56, missing: 1 })
  })

  it("an excused activity leaves both sides; a weight-0 activity is not in it (CR-05)", () => {
    const d = twoClos([{ studentId: "s1", activityId: "a2", score: 0, status: "EXCUSED" }])
    d.activities[0]!.weight = 0
    const r = analyse(d).results[0]!
    expect(r.raw.get("c1")).toEqual({ earned: 0, maxScored: 0, maxAll: 0, missing: 0, linked: 0 })
    expect(cloRawMax(d).get("c1")).toBe(50)
  })
})

describe("G2 — per activity and the distribution", () => {
  it("counts pass, fail and missing against each activity's pass mark, over enrolled only", () => {
    const d = course(
      [
        { studentId: "s1", activityId: "a1", score: 8, status: "SCORED" },
        { studentId: "s2", activityId: "a1", score: 4, status: "SCORED" },
        { studentId: "s3", activityId: "a1", score: 0, status: "SCORED" },
        { studentId: "s1", activityId: "a2", score: 0, status: "EXCUSED" },
      ],
      {
        students: [
          { id: "s1", studentCode: "1", name: "one", status: "ENROLLED" },
          { id: "s2", studentCode: "2", name: "two", status: "ENROLLED" },
          { id: "s3", studentCode: "3", name: "gone", status: "WITHDRAWN" },
        ],
      },
    )
    const [a1, a2] = activityStats(d, analyse(d), new Map([["a1", 60]]))
    expect(a1).toMatchObject({ passMark: 60, passCount: 1, failCount: 1, missingCount: 0 })
    expect(a1!.averagePercent).toBeCloseTo(60, 10)
    // Excused is not missing; no pass mark set falls back to 50.
    expect(a2).toMatchObject({ passMark: 50, passCount: 0, failCount: 0, missingCount: 1 })
    expect(a2!.averagePercent).toBeNull()
  })

  it("a score exactly on the entered pass score passes, whatever the percent rounds to (#173)", () => {
    const d = course([
      { studentId: "s1", activityId: "a1", score: 5, status: "SCORED" },
      { studentId: "s2", activityId: "a1", score: 4.99, status: "SCORED" },
    ])
    d.activities[0]!.maxScore = 7
    // 5 / 7 = 71.4285…%, stored as 71.43
    const [a1] = activityStats(d, analyse(d), new Map([["a1", 71.43]]), new Map([["a1", 5]]))
    expect(a1).toMatchObject({ passMark: 71.43, passCount: 1, failCount: 1 })
  })

  it("with no pass score entered, the percent decides, at the mark included", () => {
    const d = course([{ studentId: "s1", activityId: "a1", score: 5.8, status: "SCORED" }])
    const [a1] = activityStats(d, analyse(d), new Map([["a1", 58]]), new Map([["a1", null]]))
    expect(a1).toMatchObject({ passCount: 1, failCount: 0 })
  })

  it("atLeast forgives float noise and nothing larger", () => {
    expect(atLeast(59.99999999999999, 60)).toBe(true)
    expect(atLeast(59.9999, 60)).toBe(false)
  })

  it("bins complete totals by ten, 100 in the last bin, incomplete left out (FR-84)", () => {
    const d = course([
      { studentId: "s1", activityId: "a1", score: 10, status: "SCORED" },
      { studentId: "s1", activityId: "a2", score: 50, status: "SCORED" },
      { studentId: "s2", activityId: "a1", score: 1, status: "SCORED" },
    ])
    const bins = distribution(analyse(d))
    expect(bins).toHaveLength(10)
    expect(bins[9]).toEqual({ from: 90, to: 100, count: 1 })
    expect(bins.reduce((t, b) => t + b.count, 0)).toBe(1)
  })
})

const scored = (studentId: string, activityId: string, score: number) =>
  ({ studentId, activityId, score, status: "SCORED" }) as const
const both = (studentId: string, a1: number, a2: number) => [
  scored(studentId, "a1", a1),
  scored(studentId, "a2", a2),
]

describe("boundaries: a mark met exactly is met", () => {
  it("passes the CLO and the course at exactly the pass mark", () => {
    const d = course(both("s1", 6, 30)) // 60% everywhere
    d.course.passCriteria = 60
    const r = analyse(d).results[0]!
    expect(r.clos.get("c1")!.status).toBe("PASS")
    expect(r.coursePassed).toBe(true)
  })

  it("does not predict a failure when blanks at 0 land exactly on the pass mark", () => {
    const d = course([scored("s1", "a2", 30)]) // blank as 0 = 0.6 x 70 = 42%
    d.course.passCriteria = 42
    d.course.cloPassMark = 42
    expect(analyse(d).results[0]).toMatchObject({ passNow: true, atRiskIfZero: null })
  })

  it("counts an activity score on its pass mark as a pass", () => {
    const d = course([scored("s1", "a1", 6)])
    const [a1] = activityStats(d, analyse(d), new Map([["a1", 60]]))
    expect(a1).toMatchObject({ passCount: 1, failCount: 0 })
  })

  it("achieves a CLO when attainment equals the class target", () => {
    const d = course([...both("s1", 10, 50), ...both("s2", 0, 0)])
    d.clos[0]!.classTarget = 50
    const [c] = cloAttainment(d, analyse(d))
    expect(c).toMatchObject({ attainment: 50, target: 50, status: "ACHIEVED", atRiskCount: 1 })
    d.clos[0]!.classTarget = 51
    expect(cloAttainment(d, analyse(d))[0]!.status).toBe("NOT_ACHIEVED")
  })

  it("grades a PASS_FAIL total on the pass mark as S", () => {
    const d = course(both("s1", 6, 30))
    d.course.gradeScale = "PASS_FAIL"
    d.course.passCriteria = 60
    expect(computeGrades(d, analyse(d), []).grades.get("s1")!.grade).toBe("S")
  })

  it("gives a band its own minimum, whatever order and however floats round", () => {
    const bands = [...LADDER].reverse()
    expect(bandFor(bands, 70)).toBe("B")
    expect(bandFor(bands, 69.9999999999)).toBe("B")
    expect(bandFor(bands, 99)).toBe("A")
    expect(bandFor(bands, -1)).toBeNull()
  })
})

describe("weight-0 activities (CR-05)", () => {
  const d = course([scored("s1", "a1", 10)], {
    activities: [
      { id: "a1", name: "A1", weight: 100, maxScore: 10 },
      { id: "a2", name: "A2", weight: 0, maxScore: 50 },
    ],
    cells: [
      { activityId: "a1", objectiveId: "o1", weight: 100 },
      { activityId: "a2", objectiveId: "o1", weight: 30 },
    ],
  })

  it("neither make a score provisional nor block the course", () => {
    const a = analyse(d)
    expect(a.blockers).toEqual([])
    expect(a.results[0]).toMatchObject({ complete: true, missing: 0 })
    expect(a.results[0]!.clos.get("c1")).toMatchObject({ score: 100, provisional: false })
    expect(a.counted.map((x) => x.id)).toEqual(["a1"])
  })

  it("leave a CLO unevaluated when nothing else measures it, even with blanks as 0", () => {
    const only = course([scored("s1", "a2", 50)], {
      activities: d.activities,
      cells: [{ activityId: "a2", objectiveId: "o1", weight: 100 }],
    })
    only.cells.push({ activityId: "a1", objectiveId: "other", weight: 100 })
    expect(analyse(only).results[0]!.clos.get("c1")!.status).toBe("NOT_EVALUATED")
  })
})

describe("attainment counts", () => {
  it("counts the provisional students", () => {
    const d = course([...both("s1", 10, 50), scored("s2", "a1", 10)])
    expect(cloAttainment(d, analyse(d))[0]).toMatchObject({ provisionalCount: 1, passedCount: 2 })
  })

  it("is not evaluated, not 0, before anyone has a score", () => {
    const d = course([])
    expect(cloAttainment(d, analyse(d))[0]).toMatchObject({
      attainment: null,
      status: "NOT_EVALUATED",
    })
  })
})

describe("blockers (FR-84) name what to fix", () => {
  it("is empty for a complete set-up", () => {
    expect(blockers(course([]))).toEqual([])
  })

  it("lists an empty course", () => {
    const empty = course([], { activities: [], clos: [], objectives: [], cells: [] })
    expect(blockers(empty)).toEqual(["ยังไม่มีกิจกรรม", "ยังไม่มี CLO"])
  })

  it("names the activity whose objective links are not 100%", () => {
    const d = course([])
    d.cells[0]!.weight = 40
    expect(blockers(d)).toEqual(["A1: ผูกจุดประสงค์รวม 40% ยังไม่เป็น 100%"])
  })

  it("names the CLO without objectives or with weights off 100", () => {
    const d = course([])
    d.clos.push({ id: "c2", number: 2, description: "", classTarget: null })
    d.objectives[0]!.weight = 80
    expect(blockers(d)).toEqual([
      "CLO 1: น้ำหนักจุดประสงค์รวมยังไม่เป็น 100%",
      "CLO 2: ยังไม่มีจุดประสงค์",
    ])
  })
})

describe("distribution bins", () => {
  it("labels ten bins of ten and puts each total in its own", () => {
    const d = course(both("s1", 10, 40)) // 86%
    const bins = distribution(analyse(d))
    expect(bins.map((b) => [b.from, b.to])).toEqual(
      Array.from({ length: 10 }, (_, i) => [i * 10, i * 10 + 10]),
    )
    expect(bins.map((b) => b.count)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 1, 0])
  })
})

describe("grading refusals and warnings (CR-10)", () => {
  /** `n` students with totals that differ, on the given method. */
  function cohort(n: number, method: CourseData["course"]["gradeMethod"]) {
    const ids = Array.from({ length: n }, (_, i) => `s${i}`)
    const d = course(
      ids.flatMap((id, i) => both(id, i % 11, i)),
      {
        students: ids.map((id) => ({ id, studentCode: id, name: id, status: "ENROLLED" })),
      },
    )
    d.course.gradeMethod = method
    return computeGrades(d, analyse(d), LADDER)
  }
  const small = "น้อยกว่า 30"

  it("grades two on a curve with a small-sample warning only", () => {
    const g = cohort(2, "NORM_REFERENCED")
    expect(g.refusals).toEqual([])
    expect(g.warnings).toHaveLength(1)
    expect(g.warnings[0]).toContain(small)
  })

  it("stops warning at 30 students", () => {
    expect(cohort(29, "NORM_REFERENCED").warnings[0]).toContain(small)
    expect(cohort(30, "NORM_REFERENCED").warnings).toEqual([])
  })

  it("refuses a curve of one, without also calling it SD = 0 or small", () => {
    const g = cohort(1, "NORM_REFERENCED")
    expect(g.refusals).toEqual(["ตัดเกรดอิงกลุ่มต้องมีนักศึกษาที่คะแนนครบอย่างน้อย 2 คน"])
    expect(g.warnings).toEqual([])
    expect(g.grades.size).toBe(0)
  })

  it("has none of the curve's limits when criterion-referenced", () => {
    const g = cohort(1, "CRITERION_REFERENCED")
    expect(g).toMatchObject({ refusals: [], warnings: [], stats: { n: 1, mean: 0, sd: 0 } })
    expect(g.grades.get("s0")).toEqual({ totalPercent: 0, grade: "F", t: null })
  })

  it("has no statistics for nobody", () => {
    const d = course([])
    expect(computeGrades(d, analyse(d), LADDER).stats).toEqual({ n: 0, mean: null, sd: null })
  })

  it("refuses weights off 100, and leaves out a student no band covers", () => {
    const d = course(both("s1", 1, 1))
    d.activities[1]!.weight = 60
    const g = computeGrades(d, analyse(d), [{ grade: "A", minValue: 80 }])
    expect(g.refusals).toEqual(["สัดส่วนกิจกรรมรวม 90% ต้องเป็น 100% ก่อนตัดเกรด"])
    expect(g.grades.size).toBe(0)
  })
})

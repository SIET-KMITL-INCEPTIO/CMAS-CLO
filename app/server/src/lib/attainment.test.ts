import { describe, expect, it } from "vitest"
import {
  activityStats,
  analyse,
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

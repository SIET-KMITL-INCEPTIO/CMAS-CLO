/**
 * H1: the system's numbers against a calculation done by hand from SRS CR-03 to
 * CR-06. Every expected value is worked out in
 * docs/markdown/dev/planning/hand-calculation.md; change both together, and never
 * copy a number from the program's output into either.
 */
import { describe, expect, it } from "vitest"
import { defaultBands } from "./grade-ladder.js"
import { analyse, cloAttainment, computeGrades } from "./attainment.js"
import type { CourseData, ScoreIn, StudentIn } from "./attainment.types.js"

const student = (id: string, status: StudentIn["status"] = "ENROLLED"): StudentIn => ({
  id,
  studentCode: id,
  name: id,
  status,
})

const marks = (studentId: string, quiz?: number, mid?: number, final?: number): ScoreIn[] =>
  [
    ["quiz", quiz],
    ["mid", mid],
    ["final", final],
  ].flatMap(([activityId, score]) =>
    score === undefined
      ? []
      : [
          {
            studentId,
            activityId: activityId as string,
            score: score as number,
            status: "SCORED" as const,
          },
        ],
  )

const course = (
  students: StudentIn[],
  scores: ScoreIn[],
  over: Partial<CourseData["course"]> = {},
): CourseData => ({
  course: {
    cloPassMark: 60,
    classTarget: 100,
    passCriteria: 50,
    gradeScale: "LETTER",
    gradeMethod: "CRITERION_REFERENCED",
    ...over,
  },
  clos: [
    { id: "clo1", number: 1, description: "CLO 1", classTarget: null },
    { id: "clo2", number: 2, description: "CLO 2", classTarget: null },
  ],
  objectives: [
    { id: "o11", cloId: "clo1", number: 1, weight: 60 },
    { id: "o12", cloId: "clo1", number: 2, weight: 40 },
    { id: "o21", cloId: "clo2", number: 1, weight: 100 },
  ],
  activities: [
    { id: "quiz", name: "Quiz", weight: 20, maxScore: 10 },
    { id: "mid", name: "Midterm", weight: 30, maxScore: 40 },
    { id: "final", name: "Final", weight: 50, maxScore: 60 },
  ],
  cells: [
    { activityId: "quiz", objectiveId: "o11", weight: 100 },
    { activityId: "mid", objectiveId: "o11", weight: 50 },
    { activityId: "mid", objectiveId: "o12", weight: 50 },
    { activityId: "final", objectiveId: "o12", weight: 40 },
    { activityId: "final", objectiveId: "o21", weight: 60 },
  ],
  students,
  scores,
})

/** [CLO 1, CLO 2, course total, passed] for one student. */
function row(data: CourseData, id: string) {
  const r = analyse(data).results.find((x) => x.student.id === id)!
  return [r.clos.get("clo1")!.score, r.clos.get("clo2")!.score, r.totalScore, r.coursePassed]
}

const near = (n: number) => expect.closeTo(n, 6)

describe("H1 set 1: every score present", () => {
  const data = course(
    [student("s1"), student("s2"), student("s3")],
    [...marks("s1", 8, 30, 45), ...marks("s2", 3, 16, 24), ...marks("s3", 10, 40, 18)],
  )

  it("matches the CLO scores and course totals", () => {
    expect(row(data, "s1")).toEqual([near(76.714286), near(75), near(76), true])
    expect(row(data, "s2")).toEqual([near(36.571429), near(40), near(38), false])
    expect(row(data, "s3")).toEqual([near(84), near(30), near(65), true])
  })

  it("matches the raw marks behind each CLO (CR-03.2)", () => {
    const raw = analyse(data).results[0]!.raw
    expect(raw.get("clo1")).toMatchObject({ earned: near(56), maxScored: near(74) })
    expect(raw.get("clo2")).toMatchObject({ earned: near(27), maxScored: near(36) })
  })

  it("matches the course attainment", () => {
    const clos = cloAttainment(data, analyse(data))
    expect(clos.map((c) => [c.passedCount, c.evaluableCount, c.attainment])).toEqual([
      [2, 3, near(66.666667)],
      [1, 3, near(33.333333)],
    ])
  })
})

describe("H1 set 2: blanks, an excused score and a withdrawn student", () => {
  const data = course(
    [student("s4"), student("s5"), student("s6"), student("s7", "WITHDRAWN")],
    [
      ...marks("s4", 6, 20),
      ...marks("s6", 9, 36),
      { studentId: "s6", activityId: "final", score: null, status: "EXCUSED" },
      ...marks("s7", 0, 0, 0),
    ],
  )

  it("leaves a blank out instead of counting it as 0", () => {
    expect(row(data, "s4")).toEqual([near(53.428571), null, near(54), null])
    expect(row(data, "s5")).toEqual([null, null, null, null])
  })

  it("takes an excused activity out of both sides", () => {
    expect(row(data, "s6")).toEqual([near(90), null, near(90), true])
  })

  it("counts only enrolled students who have a score for the CLO", () => {
    const clos = cloAttainment(data, analyse(data))
    expect(clos.map((c) => [c.passedCount, c.evaluableCount, c.attainment])).toEqual([
      [1, 2, near(50)],
      [0, 0, null],
    ])
    expect(clos.map((c) => c.notEvaluatedCount)).toEqual([1, 3])
  })
})

describe("H1 set 3: a PASS_FAIL course", () => {
  const data = course(
    [student("s1"), student("s2"), student("s3")],
    [...marks("s1", 8, 30, 45), ...marks("s2", 3, 16, 24), ...marks("s3", 10, 40, 18)],
    { gradeScale: "PASS_FAIL", passCriteria: 65 },
  )

  it("gives S at or above the pass mark and U below it", () => {
    const { grades } = computeGrades(
      data,
      analyse(data),
      defaultBands("PASS_FAIL", "CRITERION_REFERENCED", 65),
    )
    expect(Object.fromEntries([...grades].map(([id, g]) => [id, g.grade]))).toEqual({
      s1: "S",
      s2: "U",
      s3: "S", // exactly 65
    })
  })
})

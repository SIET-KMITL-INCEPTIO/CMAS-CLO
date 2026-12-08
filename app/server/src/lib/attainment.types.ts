/** The rows attainment.ts reads and the per-student result it returns. */
export type CourseIn = {
  cloPassMark: number
  classTarget: number
  passCriteria: number
  gradeScale: "LETTER" | "PASS_FAIL"
  gradeMethod: "CRITERION_REFERENCED" | "NORM_REFERENCED"
}
export type CloIn = { id: string; number: number; description: string; classTarget: number | null }
export type ObjectiveIn = { id: string; cloId: string; number: number; weight: number | null }
export type ActivityIn = {
  id: string
  name: string
  weight: number
  maxScore: number
}
export type CellIn = { activityId: string; objectiveId: string; weight: number }
export type StudentIn = {
  id: string
  studentCode: string
  name: string
  status: "ENROLLED" | "WITHDRAWN"
}
export type ScoreIn = {
  studentId: string
  activityId: string
  score: number | null
  status: "SCORED" | "EXCUSED"
}

export type CourseData = {
  course: CourseIn
  clos: CloIn[]
  objectives: ObjectiveIn[]
  activities: ActivityIn[]
  cells: CellIn[]
  students: StudentIn[]
  scores: ScoreIn[]
}

/** CR-03.1: three states, never two. */
export type CloStatus = "PASS" | "AT_RISK" | "NOT_EVALUATED"
/**
 * SRS CR-03.2 (M5): the points behind a CLO's percent. An activity that measures
 * the CLO with share p% (Σ of its cells on the CLO's objectives) puts score × p/100
 * of its points into it, out of maxScore × p/100.
 */
export type CloRaw = {
  earned: number
  /** Full marks of the activities that have a score for this student. */
  maxScored: number
  /** Full marks of every counted activity on the CLO, scored or not (excused ones leave). */
  maxAll: number
  /** Counted activities on the CLO with no row for this student yet. */
  missing: number
  /** Counted, not-excused activities on the CLO. 0 = nothing measures it for this student. */
  linked: number
}

export type StudentResult = {
  student: StudentIn
  objectives: Map<string, number | null>
  clos: Map<string, { score: number | null; status: CloStatus; provisional: boolean }>
  /** CR-03.2 — raw points per CLO. */
  raw: Map<string, CloRaw>
  /** CR-05, renormalised over the activities that count for this student (EXCUSED leaves both sides). */
  totalScore: number | null
  /** The course weight (%) totalScore rests on: scored, counted activities (EXCUSED leaves). */
  assessedWeight: number
  /** Every activity with weight > 0 has a row (a score or EXCUSED) for this student (CR-05). */
  complete: boolean
  coursePassed: boolean | null
  /** Activities with weight > 0 and no row yet. */
  missing: number
  /**
   * CR-05.2: "ผ่านแล้ว / ยังไม่ผ่าน" as of now. The real verdict when the scores are complete,
   * else every blank counted as 0. null = nothing to judge, or the course is not set up (FR-84).
   * A warning on the screen only: never a grade, never part of attainment.
   */
  passNow: boolean | null
  /** CR-05.1 "เสี่ยงถ้าไม่ส่ง": below no CLO mark now, but would fail if the blanks stay at 0. */
  atRiskIfZero: { failCourse: boolean; failingCloIds: string[] } | null
}

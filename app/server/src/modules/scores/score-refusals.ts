/**
 * The rules for which score cells may be written, shared by typing (PUT) and
 * import, and what an import says when the course moved after its check (#175).
 */
import type {
  IncomingCell,
  RefusedCell,
  ScoreRepository,
  WriteContext,
} from "./score.repository.js"
import type { PutScoresInput } from "./scores.validator.js"

/** `seen`: the cell when the file was checked. `label` names it to the instructor. */
export type LabelledCell = IncomingCell & { label: string }

/** Cells named in the message; the answer carries all of them. */
const SHOWN_CHANGES = 3

export /**
 * Why cells may not be written as the course stands now. Asked inside the
 * transaction that writes, so the answer still holds when the write happens.
 */
function refusals(cells: IncomingCell[], { students, activities }: WriteContext): RefusedCell[] {
  const student = new Map(students.map((s) => [s.id, s]))
  const activity = new Map(activities.map((a) => [a.id, a]))
  const why = ({ studentId, activityId, to }: IncomingCell): string | null => {
    const s = student.get(studentId)
    const a = activity.get(activityId)
    if (!s || !a) return "นักศึกษาหรือกิจกรรมไม่ใช่ของรายวิชานี้"
    if (a.closedAt) return `${a.name} ปิดรับคะแนนแล้ว — เปิดรับคะแนนอีกครั้งก่อนแก้`
    if (s.status === "WITHDRAWN") return `${s.studentCode} ถอนรายวิชาแล้ว`
    if (s.frozen) return `${s.studentCode} เกรดถูกตรึงแล้ว`
    if (to && !to.excused && to.score > a.maxScore) return `คะแนนเกินคะแนนเต็ม ${a.maxScore}`
    return null
  }
  return cells.flatMap((c) => {
    const reason = why(c)
    return reason ? [{ studentId: c.studentId, activityId: c.activityId, reason }] : []
  })
}

/** A reason belongs to an excused cell only. */
export const misplacedReasons = (scores: PutScoresInput["scores"]): RefusedCell[] =>
  scores
    .filter((c) => c.score !== "EXCUSED" && c.reason !== undefined)
    .map(({ studentId, activityId }) => ({
      studentId,
      activityId,
      reason: "เหตุผลใส่ได้เฉพาะช่องที่ยกเว้น",
    }))

/** What stopped an import: every cell with its reason, and one sentence naming the first few. */
export function changedSinceCheck(
  cells: LabelledCell[],
  result: Pick<Awaited<ReturnType<ScoreRepository["commitImport"]>>, "refused" | "conflicts">,
) {
  const label = new Map(cells.map((c) => [`${c.studentId}|${c.activityId}`, c.label]))
  const changed = [
    ...result.refused,
    ...result.conflicts.map((c) => ({ ...c, reason: "คะแนนถูกแก้หลังตรวจไฟล์" })),
  ].map(({ studentId, activityId, reason }) => ({
    studentId,
    activityId,
    reason,
    label: label.get(`${studentId}|${activityId}`)!,
  }))
  if (!changed.length) return null
  const shown = changed.slice(0, SHOWN_CHANGES).map((c) => `${c.label} (${c.reason})`)
  const more = changed.length - shown.length
  return {
    cells: changed,
    message: `ข้อมูลเปลี่ยนไปหลังตรวจไฟล์ ยังไม่ได้บันทึกช่องใดเลย: ${shown.join(", ")}${more ? ` และอีก ${more} ช่อง` : ""}`,
  }
}

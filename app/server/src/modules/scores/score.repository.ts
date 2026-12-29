/** Score, ScoreUploadLog, UploadReject and ScoreChange reads; every write goes through writeCells (A-12). */
import { Prisma, type ScoreChangeSource } from "@prisma/client"
import { prisma } from "../../db/prisma.js"
import { lockCourseForScores } from "../../repositories/course-lock.js"
import { cellOf, writeCells, type CellValue, type CellWrite } from "./score-writer.repository.js"

/** `seen` is the cell as the client last showed it (D-3): a number, "EXCUSED" or null. */
export type IncomingCell = {
  studentId: string
  activityId: string
  to: CellValue | null
  seen: number | "EXCUSED" | null
}

type CellKey = { studentId: string; activityId: string }
const keyOf = (c: CellKey) => `${c.studentId}|${c.activityId}`

/** The rows a write depends on, read under lock in the transaction that writes. */
export type WriteContext = {
  students: { id: string; studentCode: string; status: string; frozen: boolean }[]
  activities: { id: string; name: string; maxScore: number; closedAt: Date | null }[]
}
export type RefusedCell = CellKey & { reason: string }
/** The service's rules: which cells may not be written as things stand. */
type Check = (context: WriteContext) => RefusedCell[]
type NotWritten = {
  refused: RefusedCell[]
  conflicts: (CellKey & { current: CellValue | null })[]
}

const asSeen = (v: CellValue | null) => (v === null ? null : v.excused ? "EXCUSED" : v.score)

export class ScoreRepository {
  async grid(courseId: string, enrolledOnly: boolean, skip: number, take: number) {
    const where: Prisma.StudentWhereInput = {
      courseId,
      ...(enrolledOnly ? { status: "ENROLLED" } : {}),
    }
    const [activities, total, students, progress, enrolled, course] = await Promise.all([
      prisma.activity.findMany({
        where: { courseId },
        orderBy: { order: "asc" },
        select: {
          id: true,
          name: true,
          maxScore: true,
          passScore: true,
          passMark: true,
          closedAt: true,
        },
      }),
      prisma.student.count({ where }),
      prisma.student.findMany({
        where,
        orderBy: { studentCode: "asc" },
        skip,
        take,
        select: {
          id: true,
          studentCode: true,
          name: true,
          status: true,
          scores: { select: { activityId: true, score: true, status: true, excuseReason: true } },
        },
      }),
      prisma.score.groupBy({
        by: ["activityId"],
        where: { activity: { courseId }, student: { status: "ENROLLED" } },
        _count: { _all: true },
        orderBy: { activityId: "asc" },
      }),
      prisma.student.count({ where: { courseId, status: "ENROLLED" } }),
      prisma.course.findUniqueOrThrow({
        where: { id: courseId },
        select: {
          code: true,
          name: true,
          nameEn: true,
          section: true,
          semester: true,
          year: true,
          credits: true,
          lectureHours: true,
          practiceHours: true,
          selfStudyHours: true,
          instructors: { select: { user: { select: { name: true } } } },
        },
      }),
    ])
    return { activities, total, students, progress, enrolled, course }
  }

  /**
   * D-3 · FR-63: locks what the cells depend on, then says what stands in the way:
   * cells the rules refuse, else cells that no longer hold what the client last saw.
   * The locks last until the transaction ends, so nothing it found can change before
   * the write: no closing, withdrawal, freeze or other score in between.
   * Students are locked against other score writers too: an empty cell has no row of its
   * own to lock, so two first scores for it would both find it empty and both be written.
   * Lock order is the same for every writer: course, activities, students, scores.
   */
  private async inspect(
    tx: Prisma.TransactionClient,
    courseId: string,
    cells: IncomingCell[],
    check: Check,
  ) {
    const studentIds = [...new Set(cells.map((c) => c.studentId))]
    const activityIds = [...new Set(cells.map((c) => c.activityId))]
    await lockCourseForScores(tx, courseId)
    const activities = await tx.$queryRaw<WriteContext["activities"]>`
      SELECT id, name, "maxScore", "closedAt" FROM "Activity"
       WHERE "courseId" = ${courseId} AND id = ANY(${activityIds}::text[])
       ORDER BY id FOR SHARE`
    const students = await tx.$queryRaw<WriteContext["students"]>`
      SELECT s.id, s."studentCode", s.status::text AS status,
             EXISTS (SELECT 1 FROM "StudentGrade" g WHERE g."studentId" = s.id) AS frozen
        FROM "Student" s
       WHERE s."courseId" = ${courseId} AND s.id = ANY(${studentIds}::text[])
       ORDER BY s.id FOR NO KEY UPDATE OF s`
    const refused = check({ students, activities })
    const none = { now: new Map<string, CellValue>() }
    if (refused.length) return { refused, conflicts: [], ...none }

    const current = await tx.$queryRaw<
      (CellKey & { score: number | null; status: string; excuseReason: string | null })[]
    >`SELECT "studentId", "activityId", score, status::text AS status, "excuseReason"
        FROM "Score"
       WHERE ("studentId", "activityId") IN (
         SELECT * FROM unnest(${cells.map((c) => c.studentId)}::text[],
                              ${cells.map((c) => c.activityId)}::text[]))
       ORDER BY "studentId", "activityId" FOR UPDATE`
    const now = new Map(current.map((r) => [keyOf(r), cellOf(r)]))
    const conflicts = cells
      .map((c) => ({ cell: c, current: now.get(keyOf(c)) ?? null }))
      .filter((x) => asSeen(x.current) !== x.cell.seen)
      .map(({ cell: { studentId, activityId }, current }) => ({ studentId, activityId, current }))
    return { refused, conflicts, now }
  }

  /** Writes every cell, or none and says which stood in the way (FR-63). */
  writeIfUnchanged(
    courseId: string,
    cells: IncomingCell[],
    source: ScoreChangeSource,
    userId: string,
    check: Check,
  ): Promise<NotWritten & { written: number }> {
    return prisma.$transaction(
      async (tx) => {
        const { refused, conflicts, now } = await this.inspect(tx, courseId, cells, check)
        if (refused.length || conflicts.length) return { refused, conflicts, written: 0 }
        // History records what the database held, reason included — not what the client sent.
        const writes: CellWrite[] = cells.map((c) => ({
          studentId: c.studentId,
          activityId: c.activityId,
          from: now.get(keyOf(c)) ?? null,
          to: c.to,
        }))
        return { refused, conflicts, written: await writeCells(tx, writes, source, userId) }
      },
      { timeout: 30_000 },
    )
  }

  /**
   * FR-68 / FR-71: the accepted cells, the log (even with 0 rows) and its rejects,
   * together. `seen` is the cell when the file was checked: when anything moved
   * since, nothing is written, the log included.
   */
  commitImport(
    courseId: string,
    userId: string,
    fileName: string,
    cells: IncomingCell[],
    okRows: number,
    failedRows: number,
    /** One per refused cell; a row can have several (FR-68). */
    rejects: { row: number; studentCode: string; field: string; value: string; reason: string }[],
    check: Check,
  ): Promise<NotWritten & { uploadLogId: string | null }> {
    return prisma.$transaction(
      async (tx) => {
        const { refused, conflicts, now } = await this.inspect(tx, courseId, cells, check)
        if (refused.length || conflicts.length) return { refused, conflicts, uploadLogId: null }
        const log = await tx.scoreUploadLog.create({
          data: {
            courseId,
            uploadedBy: userId,
            fileName,
            kind: "SCORE",
            recordsOk: okRows,
            recordsFail: failedRows,
            rejects: { create: rejects },
          },
          select: { id: true },
        })
        const writes: CellWrite[] = cells.map((c) => {
          const from = now.get(keyOf(c)) ?? null
          // A file says only "excused": a cell already excused keeps the reason it has.
          const to = c.to?.excused && from?.excused ? from : c.to
          return { studentId: c.studentId, activityId: c.activityId, from, to }
        })
        await writeCells(tx, writes, "IMPORT", userId, log.id)
        return { refused, conflicts, uploadLogId: log.id }
      },
      { timeout: 60_000 },
    )
  }

  /** Every stored cell of the course, for the import's check. */
  currentCells(courseId: string) {
    return prisma.score.findMany({
      where: { activity: { courseId } },
      select: {
        studentId: true,
        activityId: true,
        score: true,
        status: true,
        excuseReason: true,
      },
    })
  }

  /** Every student and activity of the course, for import matching and the template. */
  roster(courseId: string) {
    return prisma.$transaction([
      prisma.student.findMany({
        where: { courseId },
        orderBy: { studentCode: "asc" },
        select: {
          id: true,
          studentCode: true,
          name: true,
          status: true,
          grade: { select: { id: true } },
        },
      }),
      prisma.activity.findMany({
        where: { courseId },
        orderBy: { order: "asc" },
        select: { id: true, name: true, maxScore: true, closedAt: true },
      }),
    ])
  }

  async uploads(
    courseId: string,
    kind: "SCORE" | "ROSTER" | undefined,
    skip: number,
    take: number,
  ) {
    const where = { courseId, ...(kind ? { kind } : {}) }
    const [total, rows] = await Promise.all([
      prisma.scoreUploadLog.count({ where }),
      prisma.scoreUploadLog.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip,
        take,
        select: {
          id: true,
          kind: true,
          fileName: true,
          recordsOk: true,
          recordsFail: true,
          createdAt: true,
          uploader: { select: { id: true, name: true } },
        },
      }),
    ])
    return { total, rows }
  }

  uploadRejects(uploadId: string) {
    return prisma.uploadReject.findMany({
      where: { logId: uploadId },
      orderBy: { row: "asc" },
      select: { row: true, studentCode: true, field: true, value: true, reason: true },
    })
  }

  async changes(where: Prisma.ScoreChangeWhereInput, skip: number, take: number) {
    const [total, rows] = await Promise.all([
      prisma.scoreChange.count({ where }),
      prisma.scoreChange.findMany({
        where,
        orderBy: { changedAt: "desc" },
        skip,
        take,
        select: {
          id: true,
          studentId: true,
          activityId: true,
          fromScore: true,
          fromExcused: true,
          toScore: true,
          toExcused: true,
          source: true,
          note: true,
          changedAt: true,
          student: { select: { studentCode: true } },
          activity: { select: { name: true } },
          changer: { select: { id: true, name: true } },
        },
      }),
    ])
    return { total, rows }
  }

  courseHeader(courseId: string) {
    return prisma.course.findUniqueOrThrow({
      where: { id: courseId },
      select: {
        code: true,
        name: true,
        section: true,
        semester: true,
        year: true,
        instructors: { select: { user: { select: { name: true } } } },
      },
    })
  }
}

/**
 * The lookups behind course-level access: can this caller see a course, and which
 * course does a leaf row (CLO, activity, student, ...) belong to. Reads only.
 */
import { Prisma } from "@prisma/client"
import { prisma } from "../../db/prisma.js"

export type LeafParam = "studentId" | "activityId" | "objectiveId" | "cloId" | "uploadId"
export type ScopeParam = "courseId" | LeafParam

/** The course an id leads to, and whether the caller holds a CourseInstructor row on it. */
export type CourseScope = { courseId: string; teaches: boolean }

/** Fixed SQL per path param; the id itself is always a bound value. */
const COURSE_OF: Record<ScopeParam, Prisma.Sql> = {
  courseId: Prisma.sql`SELECT id AS "courseId", id AS key FROM "Course"`,
  studentId: Prisma.sql`SELECT "courseId", id AS key FROM "Student"`,
  activityId: Prisma.sql`SELECT "courseId", id AS key FROM "Activity"`,
  cloId: Prisma.sql`SELECT "courseId", id AS key FROM "CLO"`,
  uploadId: Prisma.sql`SELECT "courseId", id AS key FROM "ScoreUploadLog"`,
  objectiveId: Prisma.sql`SELECT c."courseId", o.id AS key
    FROM "BehavioralObjective" o JOIN "CLO" c ON c.id = o."cloId"`,
}

export class CourseAccessRepository {
  /** ADMIN sees every course; anyone else needs a CourseInstructor row. */
  async isVisible(courseId: string, userId: string, admin: boolean): Promise<boolean> {
    const course = await prisma.course.findFirst({
      where: admin ? { id: courseId } : { id: courseId, instructors: { some: { userId } } },
      select: { id: true },
    })
    return course !== null
  }

  /**
   * NFR-01: both questions the access hook asks about a course, in one statement,
   * and without the caller's role, so it can run beside the read of the User row.
   * Null when the id names no row.
   */
  async scopeOf(param: ScopeParam, id: string, userId: string): Promise<CourseScope | null> {
    const rows = await prisma.$queryRaw<CourseScope[]>`
      SELECT t."courseId",
             EXISTS (SELECT 1 FROM "CourseInstructor" i
                      WHERE i."courseId" = t."courseId" AND i."userId" = ${userId}) AS teaches
        FROM (${COURSE_OF[param]}) t
       WHERE t.key = ${id}`
    return rows[0] ?? null
  }
}

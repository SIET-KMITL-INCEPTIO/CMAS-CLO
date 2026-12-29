/**
 * Freezing grades and writing scores must not interleave: a grade computed from
 * scores that change before it is stored is wrong for good (CR-11). Both lock the
 * Course row first, for the length of their transaction. Score writers share the
 * lock, so they wait for each other only over the same student; a freeze waits for
 * them and they for it.
 *
 * Changing a course's activities takes the exclusive lock too: the 100% limit, the
 * order and the full marks are rules about rows another request may be writing.
 */
import type { Prisma } from "@prisma/client"

type Tx = Prisma.TransactionClient

/** Before writing scores. Read what the write depends on after this, not before. */
export async function lockCourseForScores(tx: Tx, courseId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "Course" WHERE id = ${courseId} FOR SHARE`
}

/**
 * Before changing the course's activities or their weights. Check the rules after
 * this, on rows read after it: until then another request may still change them.
 */
export async function lockCourseForActivities(tx: Tx, courseId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "Course" WHERE id = ${courseId} FOR NO KEY UPDATE`
}

/** Before computing and storing grades. NO KEY: rows that only refer to the course are not blocked. */
export async function lockCourseForFreeze(tx: Tx, courseId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "Course" WHERE id = ${courseId} FOR NO KEY UPDATE`
}

/**
 * Activity, AssessmentCriteria and CourseGroupWeight rows (design #34-#44).
 * Every multi-row write is one transaction; GROUP-mode weights are re-split
 * inside the same transaction that changed what they depend on.
 */
import { Prisma, type WeightMode } from "@prisma/client"
import { prisma } from "../../db/prisma.js"
import { splitGroupWeights } from "../../lib/weights.js"
import { lockCourseForActivities, lockCourseForScores } from "../../repositories/course-lock.js"
import { writeCells, type CellWrite } from "../scores/score-writer.repository.js"

export const ACTIVITY_SELECT = {
  id: true,
  courseId: true,
  order: true,
  name: true,
  type: true,
  typeLabel: true,
  assessmentMethod: true,
  assessmentLabel: true,
  criteriaNote: true,
  maxScore: true,
  passScore: true,
  passMark: true,
  weight: true,
  closedAt: true,
} satisfies Prisma.ActivitySelect
export type ActivityRow = Prisma.ActivityGetPayload<{ select: typeof ACTIVITY_SELECT }>

/** What the rules about a course's activities look at. */
export type CourseActivities = {
  mode: WeightMode
  activities: { id: string; order: number; weight: number }[]
}
/** The same for one activity: its row (null if it is gone) and the scores above its new full marks. */
export type ActivityNow = CourseActivities & {
  current: ActivityRow | null
  above: { count: number; highest: number | null }
}

type Tx = Prisma.TransactionClient

/** Locks the course's activities against every other change, then reads them. */
async function lockedActivities(tx: Tx, courseId: string): Promise<CourseActivities> {
  await lockCourseForActivities(tx, courseId)
  const course = await tx.course.findUniqueOrThrow({
    where: { id: courseId },
    select: { weightMode: true, activities: { select: { id: true, order: true, weight: true } } },
  })
  return { mode: course.weightMode, activities: course.activities }
}

/** The place after the last activity. */
export const nextOrder = (activities: { order: number }[]) =>
  Math.max(-1, ...activities.map((a) => a.order)) + 1

/** GROUP mode: re-split the stored group weights over the course's activities by maxScore. */
async function resplit(tx: Tx, courseId: string) {
  const course = await tx.course.findUniqueOrThrow({
    where: { id: courseId },
    select: { weightMode: true, groupWeights: { select: { type: true, weight: true } } },
  })
  if (course.weightMode !== "GROUP") return
  const activities = await tx.activity.findMany({
    where: { courseId },
    select: { id: true, type: true, typeLabel: true, maxScore: true },
    orderBy: { order: "asc" },
  })
  const groups = Object.fromEntries(course.groupWeights.map((g) => [g.type, g.weight]))
  const split = splitGroupWeights(activities, groups)
  for (const [id, weight] of split) await tx.activity.update({ where: { id }, data: { weight } })
}

export class ActivityRepository {
  async list(courseId: string) {
    const [activities, course, enrolled, scored] = await Promise.all([
      prisma.activity.findMany({
        where: { courseId },
        orderBy: { order: "asc" },
        select: ACTIVITY_SELECT,
      }),
      prisma.course.findUniqueOrThrow({
        where: { id: courseId },
        select: { weightMode: true, groupWeights: { select: { type: true, weight: true } } },
      }),
      prisma.student.count({ where: { courseId, status: "ENROLLED" } }),
      prisma.score.groupBy({
        by: ["activityId"],
        where: { activity: { courseId }, student: { status: "ENROLLED" } },
        _count: { _all: true },
        orderBy: { activityId: "asc" },
      }),
    ])
    const scoredBy = new Map(scored.map((s) => [s.activityId, (s._count as { _all: number })._all]))
    return { activities, course, enrolled, scoredBy }
  }

  findById(id: string) {
    return prisma.activity.findUnique({ where: { id }, select: ACTIVITY_SELECT })
  }

  /** Σ weight of the course's activities. */
  async totalWeight(courseId: string) {
    const agg = await prisma.activity.aggregate({
      where: { courseId },
      _sum: { weight: true },
    })
    return agg._sum.weight ?? 0
  }

  /** The method and label last saved for a custom type name in this course (design #35). */
  lastForCustomType(courseId: string, typeLabel: string) {
    return prisma.activity.findFirst({
      where: { courseId, type: "CUSTOM", typeLabel },
      orderBy: { order: "desc" },
      select: { assessmentMethod: true, assessmentLabel: true },
    })
  }

  countScores(activityId: string) {
    return prisma.score.count({ where: { activityId } })
  }

  /**
   * `plan` holds the service's rules. It gets the course's activities as they stand
   * once no one else can change them, and returns the row to write or throws.
   */
  create(
    courseId: string,
    plan: (now: CourseActivities) => Omit<Prisma.ActivityUncheckedCreateInput, "courseId">,
  ) {
    return prisma.$transaction(async (tx) => {
      const now = await lockedActivities(tx, courseId)
      const data = { ...plan(now), courseId }
      const created = await tx.activity.create({ data, select: { id: true } })
      await resplit(tx, courseId)
      return tx.activity.findUniqueOrThrow({ where: { id: created.id }, select: ACTIVITY_SELECT })
    })
  }

  /** `newMaxScore` is asked for up front: the scores above it are counted under the lock. */
  update(
    id: string,
    courseId: string,
    newMaxScore: number | undefined,
    plan: (now: ActivityNow) => Prisma.ActivityUncheckedUpdateInput,
  ) {
    return prisma.$transaction(async (tx) => {
      const now = await lockedActivities(tx, courseId)
      const current = await tx.activity.findUnique({ where: { id }, select: ACTIVITY_SELECT })
      const above =
        newMaxScore === undefined
          ? { count: 0, highest: null }
          : await tx.score
              .aggregate({
                where: { activityId: id, score: { gt: newMaxScore } },
                _count: { _all: true },
                _max: { score: true },
              })
              .then((r) => ({ count: r._count._all, highest: r._max.score }))
      await tx.activity.update({ where: { id }, data: plan({ ...now, current, above }) })
      await resplit(tx, courseId)
      return tx.activity.findUniqueOrThrow({ where: { id }, select: ACTIVITY_SELECT })
    })
  }

  /** Cascades to Score, AssessmentCriteria and ScoreChange (design #38). */
  delete(id: string, courseId: string) {
    return prisma.$transaction(async (tx) => {
      await lockCourseForActivities(tx, courseId)
      await tx.activity.delete({ where: { id } })
      await resplit(tx, courseId)
    })
  }

  /** `check` gets the ids the course has now, and throws when `order` is not exactly those. */
  async reorder(courseId: string, order: string[], check: (ids: Set<string>) => void) {
    await prisma.$transaction(async (tx) => {
      const { activities } = await lockedActivities(tx, courseId)
      check(new Set(activities.map((a) => a.id)))
      for (const [i, id] of order.entries()) {
        await tx.activity.update({ where: { id }, data: { order: i } })
      }
    })
  }

  /** Design #41: same settings and objective links, no scores, weight 0, at the end. */
  duplicate(source: ActivityRow) {
    return prisma.$transaction(async (tx) => {
      const { activities } = await lockedActivities(tx, source.courseId)
      const criteria = await tx.assessmentCriteria.findMany({
        where: { activityId: source.id },
        select: { objectiveId: true, weight: true },
      })
      const { id: _id, courseId, closedAt: _closed, ...settings } = source
      const created = await tx.activity.create({
        data: {
          ...settings,
          courseId,
          name: `${source.name} (สำเนา)`.slice(0, 200),
          weight: 0,
          order: nextOrder(activities),
          criteria: { create: criteria },
        },
        select: { id: true },
      })
      await resplit(tx, courseId)
      return tx.activity.findUniqueOrThrow({ where: { id: created.id }, select: ACTIVITY_SELECT })
    })
  }

  // ── criteria matrix (design #39-#40) ──

  // Reads only: side by side, not a batch transaction (one round trip, not six).
  matrix(courseId: string) {
    return Promise.all([
      prisma.behavioralObjective.findMany({
        where: { clo: { courseId } },
        orderBy: [{ clo: { number: "asc" } }, { number: "asc" }],
        select: {
          id: true,
          cloId: true,
          number: true,
          weight: true,
          clo: { select: { number: true } },
        },
      }),
      prisma.activity.findMany({
        where: { courseId },
        orderBy: { order: "asc" },
        select: { id: true, name: true, weight: true },
      }),
      prisma.assessmentCriteria.findMany({
        where: { activity: { courseId } },
        select: { activityId: true, objectiveId: true, weight: true },
      }),
      prisma.cLO.findMany({ where: { courseId }, select: { id: true, weight: true } }),
    ])
  }

  /** FR-44: the matrix is replaced as a whole; a cell left out is deleted. */
  async replaceMatrix(
    courseId: string,
    cells: { activityId: string; objectiveId: string; weight: number }[],
  ) {
    await prisma.$transaction(async (tx) => {
      // Two saves at once would both delete the old rows, then collide on the new ones.
      await lockCourseForActivities(tx, courseId)
      await tx.assessmentCriteria.deleteMany({ where: { activity: { courseId } } })
      await tx.assessmentCriteria.createMany({ data: cells })
    })
  }

  // ── group weights (design #42) ──

  groupInputs(courseId: string) {
    return prisma.activity.findMany({
      where: { courseId },
      orderBy: { order: "asc" },
      select: { id: true, type: true, typeLabel: true, maxScore: true },
    })
  }

  setWeightMode(courseId: string, mode: "MANUAL" | "GROUP", weights: Record<string, number>) {
    return prisma.$transaction(async (tx) => {
      await tx.course.update({ where: { id: courseId }, data: { weightMode: mode } })
      if (mode === "GROUP") {
        // Rows are kept when switching back to MANUAL; replaced only when GROUP is saved.
        await tx.courseGroupWeight.deleteMany({ where: { courseId } })
        await tx.courseGroupWeight.createMany({
          data: Object.entries(weights).map(([type, weight]) => ({ courseId, type, weight })),
        })
        await resplit(tx, courseId)
      }
      return tx.activity.findMany({
        where: { courseId },
        orderBy: { order: "asc" },
        select: { id: true, weight: true },
      })
    })
  }

  // ── close / reopen (design #43-#44) ──

  /**
   * R3: closing decides the empty cells of enrolled students — 0, excused, or
   * left for later — and records each decision as a ScoreChange (A-12).
   */
  close(
    activityId: string,
    courseId: string,
    blank: "ZERO" | "EXCUSED" | "LATER",
    reason: string | null,
    actorId: string,
  ) {
    return prisma.$transaction(
      async (tx) => {
        await lockCourseForScores(tx, courseId)
        const closedAt = new Date()
        await tx.activity.update({ where: { id: activityId }, data: { closedAt } })
        const empty = await tx.student.findMany({
          where: { courseId, status: "ENROLLED", scores: { none: { activityId } } },
          select: { id: true },
        })
        if (blank === "LATER" || empty.length === 0) {
          return { closedAt, zeroed: 0, excused: 0, pending: empty.length }
        }
        const writes: CellWrite[] = empty.map((s) => ({
          studentId: s.id,
          activityId,
          from: null,
          to: blank === "ZERO" ? { score: 0, excused: false } : { excused: true, reason },
        }))
        await writeCells(tx, writes, "CLOSE", actorId)
        return {
          closedAt,
          zeroed: blank === "ZERO" ? empty.length : 0,
          excused: blank === "EXCUSED" ? empty.length : 0,
          pending: 0,
        }
      },
      { timeout: 30_000 },
    )
  }

  async reopen(activityId: string) {
    await prisma.activity.update({ where: { id: activityId }, data: { closedAt: null } })
  }
}

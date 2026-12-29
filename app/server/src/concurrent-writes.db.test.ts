/**
 * Two people saving at the same moment, against a real database (CMAS_DB_TESTS=1).
 *
 * Firing requests together and hoping they overlap proves nothing on a fast
 * database. So each case first holds the rows the requests need, waits until
 * Postgres says every request is queued behind that hold, and only then lets
 * go. A rule checked before the lock has by then been checked by all of them.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { Prisma } from "@prisma/client"
import { prisma } from "./db/prisma.js"
import { lockCourseForScores } from "./repositories/course-lock.js"
import { courseBody, RUN_DB_TESTS, setupFixture, type Fixture } from "./test/db-fixture.js"

type Tx = Prisma.TransactionClient
type Who = Parameters<Fixture["call"]>[0]
type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE"
type Request = { who?: Who; method: Method; url: string; payload?: object }

const QUEUE_WAIT_MS = 4_000

/** Requests stuck behind a lock right now, in this database. */
async function queued() {
  const [row] = await prisma.$queryRaw<{ n: number }[]>`
    SELECT count(DISTINCT l.pid)::int AS n
      FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
     WHERE NOT l.granted AND a.datname = current_database()`
  return row!.n
}

describe.skipIf(!RUN_DB_TESTS)("two people saving at the same moment", () => {
  let f: Fixture
  let made = 0

  const req = ({ who = "teacherA", method, url, payload }: Request) =>
    f.call(who, { method, url: `/api/v1${url}`, payload })

  const make = async (url: string, payload: object) => {
    const res = await req({ method: "POST", url, payload })
    if (res.statusCode !== 201) throw new Error(`POST ${url}: ${res.statusCode} ${res.body}`)
    return res.json<{ data: { id: string } }>().data.id
  }
  const newCourse = () => make("/courses", courseBody(`TEST-RACE${++made}`))
  const activity = (courseId: string, name: string, weight?: number, more: object = {}) =>
    make(`/courses/${courseId}/activities`, { name, type: "TEST", maxScore: 10, weight, ...more })
  const newActivity = (courseId: string, name: string, weight?: number): Request => ({
    method: "POST",
    url: `/courses/${courseId}/activities`,
    payload: { name, type: "TEST", maxScore: 10, weight },
  })
  const activitiesOf = (courseId: string) =>
    prisma.activity.findMany({ where: { courseId }, orderBy: { order: "asc" } })
  const totalOf = async (courseId: string) =>
    (await activitiesOf(courseId)).reduce((s, a) => s + a.weight, 0)

  /** Runs `hold`, queues every request behind its locks, then commits it. */
  async function behind(hold: (tx: Tx) => Promise<unknown>, requests: Request[]) {
    const { sent } = await prisma.$transaction(
      async (tx) => {
        await hold(tx)
        const sent = requests.map(async (r) => await req(r))
        const until = Date.now() + QUEUE_WAIT_MS
        while ((await queued()) < requests.length) {
          if (Date.now() > until) throw new Error("the requests did not overlap")
          await new Promise((r) => setTimeout(r, 20))
        }
        return { sent }
      },
      { timeout: 15_000 },
    )
    return Promise.all(sent)
  }
  /** Every request reaches its write before any may write. */
  const together = (courseId: string, requests: Request[]) =>
    behind(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Course" WHERE id = ${courseId} FOR UPDATE`
      await tx.$queryRaw`SELECT id FROM "Activity" WHERE "courseId" = ${courseId} FOR UPDATE`
    }, requests)
  const statuses = (all: { statusCode: number }[]) => all.map((r) => r.statusCode).sort()

  beforeAll(async () => {
    f = await setupFixture()
  }, 60_000)
  afterAll(async () => {
    await f?.close()
  }, 60_000)

  describe("activity weights never pass 100% (FR-43)", () => {
    it("adding: three of 60% leave one", async () => {
      const courseId = await newCourse()
      const all = await together(
        courseId,
        ["a", "b", "c"].map((name) => newActivity(courseId, name, 60)),
      )
      expect(statuses(all)).toEqual([201, 422, 422])
      expect(all.find((r) => r.statusCode === 422)!.json().message).toContain("ไม่เกิน 40%")
      expect(await totalOf(courseId)).toBe(60)
    })

    it("editing: two raised to 60% leave one raised", async () => {
      const courseId = await newCourse()
      const ids = [await activity(courseId, "a", 10), await activity(courseId, "b", 10)]
      const all = await together(
        courseId,
        ids.map((id) => ({ method: "PATCH", url: `/activities/${id}`, payload: { weight: 60 } })),
      )
      expect(statuses(all)).toEqual([200, 422])
      expect(await totalOf(courseId)).toBe(70)
    })

    it("adding while another is edited", async () => {
      const courseId = await newCourse()
      const id = await activity(courseId, "a", 10)
      const all = await together(courseId, [
        { method: "PATCH", url: `/activities/${id}`, payload: { weight: 70 } },
        newActivity(courseId, "b", 70),
      ])
      expect(all.filter((r) => r.statusCode === 422)).toHaveLength(1)
      expect(await totalOf(courseId)).toBeLessThanOrEqual(100)
    })

    it("switching to group weights while one is added", async () => {
      const courseId = await newCourse()
      await activity(courseId, "a", 50)
      const all = await together(courseId, [
        {
          method: "PUT",
          url: `/courses/${courseId}/group-weights`,
          payload: { mode: "GROUP", weights: { TEST: 100 } },
        },
        newActivity(courseId, "b", 50),
      ])
      expect(all[0]!.statusCode).toBe(200)
      expect([201, 422]).toContain(all[1]!.statusCode)
      expect(await totalOf(courseId)).toBeCloseTo(100)
    })

    it("in group mode, the group's weight is split over all that were added", async () => {
      const courseId = await newCourse()
      await activity(courseId, "a", 0)
      await req({
        method: "PUT",
        url: `/courses/${courseId}/group-weights`,
        payload: { mode: "GROUP", weights: { TEST: 90 } },
      })
      const all = await together(courseId, [newActivity(courseId, "b"), newActivity(courseId, "c")])
      expect(statuses(all)).toEqual([201, 201])
      expect((await activitiesOf(courseId)).map((a) => a.weight)).toEqual([30, 30, 30])
    })
  })

  describe("activities", () => {
    it("added or copied together, each gets its own place in the order", async () => {
      const courseId = await newCourse()
      const id = await activity(courseId, "a", 10)
      const all = await together(courseId, [
        newActivity(courseId, "b", 10),
        newActivity(courseId, "c", 10),
        { method: "POST", url: `/activities/${id}/duplicate` },
      ])
      expect(statuses(all)).toEqual([201, 201, 201])
      expect((await activitiesOf(courseId)).map((a) => a.order)).toEqual([0, 1, 2, 3])
    })

    it("two opposite reorders both answer, and one of them holds", async () => {
      const courseId = await newCourse()
      const ids = []
      for (const name of ["a", "b", "c"]) ids.push(await activity(courseId, name, 10))
      const reversed = [...ids].reverse()
      const all = await together(
        courseId,
        [ids, reversed].map((order) => ({
          method: "PATCH",
          url: `/courses/${courseId}/activities/reorder`,
          payload: { order },
        })),
      )
      expect(statuses(all)).toEqual([200, 200])
      expect([ids, reversed]).toContainEqual((await activitiesOf(courseId)).map((a) => a.id))
    })

    it("the objective table saved twice keeps one of the two, whole", async () => {
      const courseId = await newCourse()
      const cloId = await make(`/courses/${courseId}/clos`, {
        number: 1,
        description: "c",
        bloomLevel: "APPLY",
      })
      const objectiveId = await make(`/clos/${cloId}/objectives`, { number: 1, description: "o" })
      const activityId = await activity(courseId, "a", 100)
      const all = await together(
        courseId,
        [30, 70].map((weight) => ({
          method: "PUT",
          url: `/courses/${courseId}/criteria`,
          payload: { cells: [{ activityId, objectiveId, weight }] },
        })),
      )
      expect(statuses(all)).toEqual([200, 200])
      const cells = await prisma.assessmentCriteria.findMany({ where: { activityId } })
      expect(cells).toHaveLength(1)
      expect([30, 70]).toContain(cells[0]!.weight)
    })
  })

  describe("scores", () => {
    const scored = async () => {
      const courseId = await newCourse()
      const activityId = await activity(courseId, "a", 100)
      const studentId = await make(`/courses/${courseId}/students`, {
        studentCode: "S1",
        name: "s",
      })
      return { courseId, activityId, studentId }
    }

    it("one cell saved by two people: one is written, the other is told (D-3)", async () => {
      const { courseId, activityId, studentId } = await scored()
      const all = await together(
        courseId,
        [4, 7].map((score) => ({
          method: "PUT",
          url: `/courses/${courseId}/scores`,
          payload: { scores: [{ studentId, activityId, score, from: null }] },
        })),
      )
      expect(statuses(all)).toEqual([200, 409])
      const kept = all[0]!.statusCode === 200 ? 4 : 7
      expect(all.find((r) => r.statusCode === 409)!.json().errors.cells[0].current).toBe(kept)
      expect((await prisma.score.findMany({ where: { activityId } })).map((s) => s.score)).toEqual([
        kept,
      ])
      expect(await prisma.scoreChange.count({ where: { activityId } })).toBe(1)
    })

    it("full marks lowered while a higher score is being saved is refused (NFR-12)", async () => {
      const { courseId, activityId, studentId } = await scored()
      const [res] = await behind(
        async (tx) => {
          // What a score save holds and writes (ScoreRepository.inspect).
          await lockCourseForScores(tx, courseId)
          await tx.$queryRaw`SELECT id FROM "Activity" WHERE id = ${activityId} FOR SHARE`
          await tx.score.create({ data: { studentId, activityId, score: 8 } })
        },
        [{ method: "PATCH", url: `/activities/${activityId}`, payload: { maxScore: 5 } }],
      )
      expect(res!.statusCode).toBe(422)
      expect(res!.json().errors).toEqual({ conflictingScores: 1, maxExistingScore: 8 })
      const [kept] = await activitiesOf(courseId)
      expect(kept!.maxScore).toBe(10)
    })
  })

  it("two instructors removed together: one stays (S-9)", async () => {
    const courseId = await newCourse()
    const { teacherA, teacherB } = f.users
    await req({
      method: "POST",
      url: `/courses/${courseId}/instructors`,
      payload: { userId: teacherB.id },
    })
    const all = await together(
      courseId,
      [teacherA, teacherB].map((u, i) => ({
        // Each removes the other, so neither has lost access before asking.
        who: i === 0 ? "teacherB" : "teacherA",
        method: "DELETE",
        url: `/courses/${courseId}/instructors/${u.id}`,
      })),
    )
    expect(statuses(all)).toEqual([200, 422])
    expect(await prisma.courseInstructor.count({ where: { courseId } })).toBe(1)
  })
})

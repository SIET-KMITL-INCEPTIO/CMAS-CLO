/**
 * #175 against a real database (CMAS_DB_TESTS=1): between checking a file and
 * confirming it the course can move. The confirmation checks again inside the
 * transaction that writes, and saves nothing when a cell is not what it was.
 * Also: a freeze and a score write never interleave (CR-11).
 */
import * as XLSX from "xlsx"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import { prisma } from "../../db/prisma.js"
import { lockCourseForFreeze, lockCourseForScores } from "../../repositories/course-lock.js"
import { courseBody, RUN_DB_TESTS, setupFixture, type Fixture } from "../../test/db-fixture.js"

const BOUNDARY = "----cmas-test-boundary"

/** Holds a transaction open: `entered` when it has its lock, `release` to let it commit. */
function gate() {
  let open!: () => void
  let enter!: () => void
  const released = new Promise<void>((r) => (open = r))
  const entered = new Promise<void>((r) => (enter = r))
  return { entered, enter, released, release: open }
}

/** Waits until some session is blocked on a lock, so the order of the race is certain. */
async function untilBlocked() {
  for (let i = 0; i < 100; i++) {
    const [row] = await prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_stat_activity
       WHERE datname = current_database() AND wait_event_type = 'Lock'`
    if (row!.n > 0) return
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error("nothing ever waited for the lock")
}

describe.skipIf(!RUN_DB_TESTS)("confirming an import after the course moved (#175)", () => {
  let f: Fixture
  let courseId: string
  let quiz: string
  let lab: string
  let s1: string
  let s2: string

  const req = (method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
    f.call("teacherA", { method, url: `/api/v1${url}`, payload })

  /** Checks a file with one row per student: code, name, Quiz, Lab. */
  async function check(rows: unknown[][]): Promise<string> {
    const wb = XLSX.utils.book_new()
    const head = ["รหัสนักศึกษา", "ชื่อ-นามสกุล", `Quiz [${quiz}]`, `Lab [${lab}]`]
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([head, ...rows]), "s")
    const res = await f.call("teacherA", {
      method: "POST",
      url: `/api/v1/courses/${courseId}/scores/import/preview`,
      headers: { "content-type": `multipart/form-data; boundary=${BOUNDARY}` },
      payload: Buffer.concat([
        Buffer.from(
          `--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="s.xlsx"\r\n` +
            "Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet\r\n\r\n",
        ),
        XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer,
        Buffer.from(`\r\n--${BOUNDARY}--\r\n`),
      ]),
    })
    expect(res.statusCode).toBe(200)
    expect(res.json().data.summary.failed).toBe(0)
    return res.json().data.previewToken
  }
  const commit = (previewToken: string) =>
    req("POST", `/courses/${courseId}/scores/import/commit`, { previewToken })
  const put = (studentId: string, activityId: string, score: unknown, from: unknown) =>
    req("PUT", `/courses/${courseId}/scores`, {
      scores: [{ studentId, activityId, score, from }],
    })
  const scores = () =>
    prisma.score.findMany({
      where: { activity: { courseId } },
      select: { studentId: true, activityId: true, score: true, excuseReason: true },
    })

  /** Refused as a whole: 409 naming the cell, no score, no change row, no upload log. */
  async function expectNothingSaved(token: string, named: string, before = 0) {
    const res = await commit(token)
    expect(res.statusCode).toBe(409)
    expect(res.json().message).toContain(named)
    expect(await prisma.score.count({ where: { activity: { courseId } } })).toBe(before)
    expect(await prisma.scoreUploadLog.count({ where: { courseId } })).toBe(0)
    expect(
      await prisma.scoreChange.count({ where: { source: "IMPORT", activity: { courseId } } }),
    ).toBe(0)
    return res
  }

  beforeAll(async () => {
    f = await setupFixture()
  }, 120_000)
  afterAll(async () => {
    await f?.close()
  }, 60_000)

  let n = 0
  beforeEach(async () => {
    n += 1
    courseId = (await req("POST", "/courses", courseBody(`TEST-R${n}`))).json().data.id
    const activity = async (name: string) =>
      (
        await req("POST", `/courses/${courseId}/activities`, {
          name,
          type: "TEST",
          maxScore: 20,
          weight: 50,
        })
      ).json().data.id as string
    quiz = await activity("Quiz")
    lab = await activity("Lab")
    const student = async (studentCode: string) =>
      (await prisma.student.create({ data: { courseId, studentCode, name: studentCode } })).id
    s1 = await student("7701")
    s2 = await student("7702")
  })

  it("saves the file when nothing moved", async () => {
    const res = await commit(await check([["7701", "", 5, 6]]))
    expect(res.statusCode).toBe(200)
    expect(res.json().data).toMatchObject({ recordsOk: 1, recordsFail: 0 })
    expect(await scores()).toHaveLength(2)
  })

  it("refuses when someone edited one of the cells, and names it", async () => {
    const token = await check([
      ["7701", "", 5, 6],
      ["7702", "", 7, 8],
    ])
    expect((await put(s2, quiz, 11, null)).statusCode).toBe(200)
    const res = await expectNothingSaved(token, "7702 Quiz", 1)
    expect(res.json().errors.cells).toEqual([
      expect.objectContaining({ studentId: s2, activityId: quiz }),
    ])
    expect((await scores())[0]!.score).toBe(11)
  })

  it("ignores an edit to a cell the file leaves empty", async () => {
    const token = await check([["7701", "", 5, null]])
    expect((await put(s1, lab, 3, null)).statusCode).toBe(200)
    expect((await commit(token)).statusCode).toBe(200)
  })

  it("refuses when the activity was closed", async () => {
    const token = await check([["7701", "", 5, 6]])
    await prisma.activity.update({ where: { id: lab }, data: { closedAt: new Date() } })
    await expectNothingSaved(token, "7701 Lab")
  })

  it("refuses when the student withdrew", async () => {
    const token = await check([
      ["7701", "", 5, 6],
      ["7702", "", 7, 8],
    ])
    expect((await req("POST", `/students/${s2}/withdraw`)).statusCode).toBe(200)
    await expectNothingSaved(token, "7702 ถอนรายวิชาแล้ว")
  })

  it("refuses when the grade was frozen", async () => {
    const token = await check([["7701", "", 5, 6]])
    await prisma.studentGrade.create({ data: { studentId: s1, totalPercent: 80, grade: "A" } })
    await expectNothingSaved(token, "เกรดถูกตรึงแล้ว")
  })

  it("keeps the reason of a cell that was already excused", async () => {
    const excuse = await req("PUT", `/courses/${courseId}/scores`, {
      scores: [{ studentId: s1, activityId: quiz, score: "EXCUSED", reason: "ป่วย", from: null }],
    })
    expect(excuse.statusCode).toBe(200)
    expect((await commit(await check([["7701", "", "ยกเว้น", 6]]))).statusCode).toBe(200)
    const cell = (await scores()).find((c) => c.activityId === quiz)
    expect(cell).toMatchObject({ score: null, excuseReason: "ป่วย" })
  })

  it("a score written while grades are being frozen waits, then is refused", async () => {
    const g = gate()
    const freeze = prisma.$transaction(async (tx) => {
      await lockCourseForFreeze(tx, courseId)
      g.enter()
      await g.released
      await tx.studentGrade.create({ data: { studentId: s1, totalPercent: 80, grade: "A" } })
    })
    await g.entered
    const writing = put(s1, quiz, 9, null)
    await untilBlocked()
    g.release()
    await freeze
    expect((await writing).statusCode).toBe(422)
    expect(await scores()).toEqual([])
  })

  it("a freeze waits for a score being written, then grades with that score", async () => {
    // One CLO holding both activities, so the course can be graded.
    const clo = await req("POST", `/courses/${courseId}/clos`, {
      number: 1,
      description: "c",
      bloomLevel: "APPLY",
    })
    expect(clo.statusCode).toBe(201)
    await prisma.score.createMany({
      data: [
        { studentId: s1, activityId: quiz, score: 0, status: "SCORED" },
        { studentId: s1, activityId: lab, score: 20, status: "SCORED" },
      ],
    })
    const g = gate()
    const writing = prisma.$transaction(async (tx) => {
      await lockCourseForScores(tx, courseId)
      await tx.score.update({
        where: { studentId_activityId: { studentId: s1, activityId: quiz } },
        data: { score: 20 },
      })
      g.enter()
      await g.released
    })
    await g.entered
    const freezing = req("POST", `/courses/${courseId}/grading/run`)
    await untilBlocked()
    g.release()
    await writing
    const res = await freezing
    expect(res.json()).toMatchObject({ data: { issued: 1 } })
    const grade = await prisma.studentGrade.findUnique({ where: { studentId: s1 } })
    expect(grade?.totalPercent).toBe(100)
  })
})

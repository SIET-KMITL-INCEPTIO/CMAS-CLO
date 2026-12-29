/**
 * NFR-08 · ST-NFR-04 end to end (CMAS_DB_TESTS=1): add, search, score and be
 * refused, then read everything the server logged.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { buildApp, loggerOptions } from "./app.js"
import { courseBody, RUN_DB_TESTS, setupFixture, type Fixture } from "./test/db-fixture.js"

const NAME = "Pdpa Testperson"
const CODE = "6699887766"
const SCORE = 17.3125

describe.skipIf(!RUN_DB_TESTS)("nothing about a student is logged", () => {
  let f: Fixture
  let app: Awaited<ReturnType<typeof buildApp>>
  const lines: string[] = []

  beforeAll(async () => {
    f = await setupFixture()
    app = await buildApp({
      logger: { ...loggerOptions, level: "trace", stream: { write: (l) => void lines.push(l) } },
    })
  }, 120_000)
  afterAll(async () => {
    await app?.close()
    await f?.close()
  }, 60_000)

  it("keeps the name, code and score out of every log line", async () => {
    const call = (method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
      app.inject({
        method,
        url: `/api/v1${url}`,
        payload,
        headers: { authorization: f.users.teacherA.bearer },
      })

    const courseId = (await call("POST", "/courses", courseBody("TEST-PDPA"))).json().data.id
    const activityId = (
      await call("POST", `/courses/${courseId}/activities`, {
        name: "Quiz",
        type: "TEST",
        maxScore: 20,
        weight: 100,
      })
    ).json().data.id
    const student = { studentCode: CODE, name: NAME }
    const added = await call("POST", `/courses/${courseId}/students`, student)
    expect(added.statusCode).toBe(201)
    const studentId = added.json().data.id

    expect((await call("POST", `/courses/${courseId}/students`, student)).statusCode).toBe(409)
    for (const q of [CODE, NAME]) {
      const found = await call("GET", `/courses/${courseId}/students?q=${encodeURIComponent(q)}`)
      expect(found.json().data).toHaveLength(1)
    }
    const cell = { studentId, activityId, score: SCORE, from: null }
    expect((await call("PUT", `/courses/${courseId}/scores`, { scores: [cell] })).statusCode).toBe(
      200,
    )
    const tooHigh = { ...cell, score: 99.5625, from: SCORE }
    expect(
      (await call("PUT", `/courses/${courseId}/scores`, { scores: [tooHigh] })).statusCode,
    ).toBeGreaterThanOrEqual(400)

    const log = lines.join("")
    expect(lines.length).toBeGreaterThan(0)
    for (const secret of [NAME, "Testperson", CODE, String(SCORE), "99.5625"])
      expect(log).not.toContain(secret)
  })
})

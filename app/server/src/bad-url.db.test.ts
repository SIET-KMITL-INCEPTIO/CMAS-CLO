/**
 * #188: a wrong value in the address (an id, a query field) is a 400 or a 404 on
 * every route, never a 500, and it changes nothing: a DELETE is tried too.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { RUN_DB_TESTS, UNUSED_ID } from "./test/db-fixture.js"
import { fingerprint, setupWholeCourse, type WholeCourse } from "./test/whole-course.js"
import { urlOf } from "./test/route-table.js"

vi.mock("./middlewares/rate-limit.js", async (original) => ({
  ...(await original<typeof import("./middlewares/rate-limit.js")>()),
  importLimit: () => async () => undefined,
}))

const BAD_IDS = {
  "not an id": "not-an-id",
  "an id of nothing": UNUSED_ID,
  "a number": "1",
  SQL: "' OR 1=1 --",
  "a path": "../../users",
  Thai: "รายวิชา",
  NUL: "cl\0",
  "too long": "c".repeat(300),
}

/** Free text: any value is a fair search, so only these are wrong. */
const TEXT = { NUL: "a\0", "too long": "a".repeat(500) }
const CHOICE = { "not on the list": "nope", empty: "", NUL: "\0", SQL: "1; DROP TABLE x" }
const NUMBER = { text: "abc", negative: "-1", zero: "0", "a fraction": "1.5", "too large": "1e300" }
const badValues = (name: string, value: string): Record<string, string> =>
  name === "q" ? TEXT : /^\d+$/.test(value) ? NUMBER : CHOICE

describe.skipIf(!RUN_DB_TESTS)("a wrong value in the address (#188)", () => {
  let c: WholeCourse
  let before: Record<string, string>
  beforeAll(async () => {
    c = await setupWholeCourse("TEST-URL")
    before = await fingerprint()
  }, 120_000)
  afterAll(async () => c?.close(), 60_000)

  it("an id: 400 or 404 on every route that takes one", async () => {
    const chosen = c.routes.filter((r) => r.url.includes(":"))
    expect(chosen.length).toBeGreaterThan(70)
    const bad: string[] = []
    for (const route of chosen) {
      for (const [, param] of route.url.matchAll(/:(\w+)/g)) {
        for (const [what, value] of Object.entries(BAD_IDS)) {
          const name = param === "id" ? "userId" : param!
          const ids = { ...c.ids, [name]: encodeURIComponent(value) }
          const res = await c.call(route, { url: urlOf(route, c.sampleOf(route), ids) })
          if (![400, 404].includes(res.statusCode))
            bad.push(
              `${route.key} | ${param} = ${what} | ${res.statusCode} ${res.body.slice(0, 90)}`,
            )
        }
      }
    }
    expect(bad).toEqual([])
    expect(await fingerprint()).toEqual(before)
  }, 300_000)

  it("a query field: 400 on every route that reads one", async () => {
    const chosen = c.routes.filter((r) => c.sampleOf(r).query)
    expect(chosen.length).toBeGreaterThan(12)
    const bad: string[] = []
    for (const route of chosen) {
      const sample = c.sampleOf(route)
      for (const [name, value] of Object.entries(sample.query!)) {
        const tries = Object.entries(badValues(name, value)).map(
          ([what, v]) =>
            [
              what,
              urlOf(route, { ...sample, query: { ...sample.query, [name]: v } }, c.ids),
            ] as const,
        )
        const twice = `${urlOf(route, sample, c.ids)}&${name}=${encodeURIComponent(value)}`
        for (const [what, url] of [...tries, ["given twice", twice] as const]) {
          const res = await c.call(route, { url })
          if (res.statusCode !== 400)
            bad.push(
              `${route.key} | ${name} = ${what} | ${res.statusCode} ${res.body.slice(0, 90)}`,
            )
        }
      }
    }
    expect(bad).toEqual([])
    expect(await fingerprint()).toEqual(before)
  }, 300_000)

  it("a page far past the end is an empty page, not a 500", async () => {
    for (const route of c.routes.filter((r) => c.sampleOf(r).query?.page)) {
      const sample = c.sampleOf(route)
      for (const page of ["1000000", "99999999999", String(Number.MAX_SAFE_INTEGER)]) {
        const url = urlOf(route, { ...sample, query: { ...sample.query, page } }, c.ids)
        const res = await c.call(route, { url })
        expect([200, 400], `${route.key} page=${page} ${res.body}`).toContain(res.statusCode)
      }
    }
  }, 60_000)
})

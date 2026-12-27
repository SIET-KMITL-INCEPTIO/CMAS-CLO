/**
 * #187: a body of the wrong shape is a 400 on every route that writes, never a
 * 500, and it writes nothing. The bodies are made from each route's own sample
 * (test/route-table.ts) by breaking one thing at a time, so a new route, and a
 * new field in a sample, is tested the day it is added.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { RUN_DB_TESTS } from "./test/db-fixture.js"
import { isWrite, type Sample, type TableRoute } from "./test/route-table.js"
import { fingerprint, setupWholeCourse, type WholeCourse } from "./test/whole-course.js"

// Ten imports a minute per person: fewer than the bodies tried here. It has its own tests.
vi.mock("./middlewares/rate-limit.js", async (original) => ({
  ...(await original<typeof import("./middlewares/rate-limit.js")>()),
  importLimit: () => async () => undefined,
}))
vi.mock("./lib/google.js", async (original) => ({
  ...(await original<typeof import("./lib/google.js")>()),
  verifyGoogleIdToken: async () => Promise.reject(new Error("not Google's")),
}))

type Json = Record<string, unknown>
const parent = (body: Json, path: string) => {
  const keys = path.split(".")
  const last = keys.pop()!
  return [keys.reduce((at, k) => at[k] as Json, body), last] as const
}
const withField = (body: Json, path: string, value: unknown): Json => {
  const copy = structuredClone(body)
  const [at, key] = parent(copy, path)
  at[key] = value
  return copy
}
const without = (body: Json, path: string): Json => {
  const copy = structuredClone(body)
  const [at, key] = parent(copy, path)
  if (Array.isArray(at)) at.splice(Number(key), 1)
  else delete at[key]
  return copy
}
/** Every field at every depth: "scores", "scores.0", "scores.0.studentId", ... */
const paths = (value: unknown, at = ""): string[] =>
  typeof value !== "object" || value === null
    ? []
    : Object.entries(value).flatMap(([k, v]) => [at + k, ...paths(v, `${at}${k}.`)])

/** Each broken body with the name it is reported under. */
function brokenBodies(sample: Sample): [string, unknown][] {
  const good = sample.json!
  const out: [string, unknown][] = [
    ["null", null],
    ["a list", []],
    ["a string", "x"],
    ["a number", 5],
    ["an extra field", { ...good, surprise: 1 }],
  ]
  if (!sample.bodyOptional) out.push(["{}", {}])
  for (const path of paths(good)) {
    const [at, key] = parent(good, path)
    const value = at[key]
    const set = (what: string, bad: unknown) =>
      out.push([`${path} = ${what}`, withField(good, path, bad)])

    if (!sample.optional?.includes(path)) out.push([`no ${path}`, without(good, path)])
    if (!sample.nullable?.includes(path)) set("null", null)
    if (Array.isArray(value)) {
      set("not a list", {})
      set("a string", "x")
    } else if (typeof value === "object" && value !== null) {
      set("a list", [])
      if (/\.\d+$/.test(path)) set("an extra field in it", { ...value, surprise: 1 })
    } else {
      set("an object", {})
      set("a list", [value])
      if (typeof value === "string") {
        set("a number", -5)
        if (!sample.emptyOk?.includes(path)) set("empty", "")
        set("too long", "ก".repeat(20_000))
        set("NUL", `${value}\0`)
        set("half a character", `${value}\ud800`)
      }
      if (typeof value === "number") {
        set("negative", -1)
        set("text", String(value))
        set("too large", 1e300)
      }
      if (typeof value === "boolean") set("text", "true")
      if (value === null) set("negative", -1)
    }
  }
  return out
}

describe.skipIf(!RUN_DB_TESTS)("a body of the wrong shape (#187)", () => {
  let c: WholeCourse
  let writes: TableRoute[]

  beforeAll(async () => {
    c = await setupWholeCourse("TEST-BODY")
    writes = c.routes.filter(isWrite)
  }, 120_000)
  afterAll(async () => c?.close(), 60_000)

  it("is a 400 on every write, and nothing is written", async () => {
    const takesJson = writes.filter((r) => c.sampleOf(r).json)
    expect(takesJson.length).toBeGreaterThan(25)
    const bad: string[] = []
    let tried = 0
    let before = await fingerprint()
    for (const route of takesJson) {
      for (const [what, payload] of brokenBodies(c.sampleOf(route))) {
        tried++
        const res = await c.call(route, {
          payload: JSON.stringify(payload),
          headers: { "content-type": "application/json" },
        })
        if (res.statusCode !== 400)
          bad.push(`${route.key} | ${what} | ${res.statusCode} ${res.body.slice(0, 90)}`)
      }
      const after = await fingerprint()
      const changed = Object.keys(after).filter((t) => after[t] !== before[t])
      if (changed.length) bad.push(`${route.key} | wrote to ${changed.join(", ")}`)
      before = after
    }
    expect(tried).toBeGreaterThan(500)
    expect(bad).toEqual([])
  }, 300_000)

  it("a route that needs a body refuses none at all; the others are listed in the route table", async () => {
    const needsBody = writes.filter((r) => {
      const s = c.sampleOf(r)
      return !s.noBody && !s.bodyOptional
    })
    const before = await fingerprint()
    for (const route of needsBody) {
      const res = await c.call(route, {
        payload: undefined,
        headers: { "content-type": undefined },
      })
      expect(res.statusCode, `${route.key} ${res.body}`).toBe(400)
    }
    expect(await fingerprint()).toEqual(before)
  }, 60_000)

  // Last, because it writes. Were a sample itself refused, every 400 above would prove nothing.
  it("the unbroken body is not a 400", async () => {
    const refused: string[] = []
    for (const route of writes.filter((r) => c.sampleOf(r).json)) {
      const res = await c.call(route)
      // Rules that need more than one valid row may still say no (401, 409, 422).
      if (res.statusCode === 400 || res.statusCode >= 500)
        refused.push(`${route.key} | ${res.statusCode} ${res.body.slice(0, 200)}`)
    }
    expect(refused).toEqual([])
  }, 60_000)
})

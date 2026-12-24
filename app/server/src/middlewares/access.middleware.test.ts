/**
 * The access hook with the User row and the course read side by side (NFR-01):
 * the answers must be exactly those of reading one after the other. Database mocked.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { FastifyInstance } from "fastify"
import { signAccessToken } from "../lib/jwt.js"

const COURSE = "cjld2cjxh0000qzrmn831i7rn"
const ACTIVE = { role: "INSTRUCTOR", isActive: true, status: "ACTIVE" }

const db = vi.hoisted(() => ({
  user: null as Record<string, unknown> | null,
  scope: [] as { courseId: string; teaches: boolean }[],
  course: vi.fn(),
  denied: vi.fn(async (_: unknown) => ({})),
}))
vi.mock("../db/prisma.js", () => ({
  prisma: {
    user: { findUnique: vi.fn(async () => db.user) },
    $queryRaw: (...args: unknown[]) => {
      db.course(...args)
      return Promise.resolve(db.scope)
    },
    $executeRaw: vi.fn(async () => 1),
    authEvent: { create: db.denied },
  },
}))
const { buildApp } = await import("../app.js")

let app: FastifyInstance
let bearer: string
beforeAll(async () => {
  bearer = `Bearer ${await signAccessToken({ sub: "u1", role: "ADMIN" })}` // a stale claim: never used
  app = await buildApp({
    extraRoutes: async (api) => {
      const who = async (req: { userRole?: string; courseId?: string }) => ({
        role: req.userRole,
        courseId: req.courseId ?? null,
      })
      api.get("/probe/courses/:courseId", { config: { access: { cap: "course.view" } } }, who)
      api.put("/probe/courses/:courseId", { config: { access: { cap: "score.edit" } } }, who)
      api.get("/probe/clos/:cloId", { config: { access: { cap: "course.view" } } }, who)
      api.get("/probe/me", { config: { access: "authenticated" } }, who)
    },
  })
})
afterAll(async () => app.close())
beforeEach(() => {
  vi.clearAllMocks()
  db.user = { ...ACTIVE }
  db.scope = [{ courseId: COURSE, teaches: true }]
})
const call = (url: string, method: "GET" | "PUT" = "GET", authorization: string | null = bearer) =>
  app.inject({
    method,
    url: `/api/v1/probe${url}`,
    headers: authorization ? { authorization } : {},
  })

describe("access hook", () => {
  it("lets the course's instructor in, with the LIVE role and the course found", async () => {
    expect((await call(`/courses/${COURSE}`)).json()).toEqual({
      role: "INSTRUCTOR",
      courseId: COURSE,
    })
    expect((await call(`/clos/${COURSE}`)).json().courseId).toBe(COURSE)
  })

  it.each([
    ["not your course", [{ courseId: COURSE, teaches: false }]],
    ["no such course", []],
  ])("%s: the same 404", async (_n, scope) => {
    db.scope = scope
    const res = await call(`/courses/${COURSE}`)
    expect(res.statusCode).toBe(404)
    expect(res.json()).toEqual({ success: false, message: "ไม่พบรายวิชาที่ระบุ" })
  })

  it("a malformed id is that 404 too, without asking the database about a course", async () => {
    expect((await call("/courses/1%20OR%201")).statusCode).toBe(404)
    expect(db.course).not.toHaveBeenCalled()
  })

  it("an ADMIN sees a course they do not teach, but does no teaching work (D-1), and it is logged", async () => {
    db.user = { ...ACTIVE, role: "ADMIN" }
    db.scope = [{ courseId: COURSE, teaches: false }]
    expect((await call(`/courses/${COURSE}`)).statusCode).toBe(200)
    expect((await call(`/courses/${COURSE}`, "PUT")).statusCode).toBe(403)
    expect(db.denied).toHaveBeenCalledTimes(1)
    db.scope = []
    expect((await call(`/courses/${COURSE}`)).statusCode).toBe(404)
  })

  it.each([
    ["missing", null],
    ["deactivated", { ...ACTIVE, isActive: false }],
    ["pending", { ...ACTIVE, status: "PENDING" }],
  ])("a %s account is 401 whether or not the course exists", async (_n, user) => {
    db.user = user
    const real = await call(`/courses/${COURSE}`)
    db.scope = []
    const none = await call(`/courses/${COURSE}`)
    const bad = await call("/courses/x")
    expect([real.statusCode, none.statusCode, bad.statusCode]).toEqual([401, 401, 401])
    expect(real.json()).toEqual(none.json())
    expect((await call("/me")).statusCode).toBe(401)
  })

  it.each([null, "Bearer forged", "Basic abc"])("token %j: 401, nothing looked up", async (t) => {
    expect((await call(`/courses/${COURSE}`, "GET", t)).statusCode).toBe(401)
    expect(db.course).not.toHaveBeenCalled()
  })
})

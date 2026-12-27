/**
 * #189: whatever goes wrong, on whichever route, the answer is
 * `{ success: false, message }` with a Thai message (NFR-10), a broken request
 * is a 4xx, and nothing of Prisma's or a stack trace reaches the caller.
 *
 * No database is needed: the client is replaced by one that fails the way each
 * test asks for, and the two lookups of the access hook are answered by hand.
 */
import { readdirSync, readFileSync } from "node:fs"
import { connect, type AddressInfo } from "node:net"
import { Prisma } from "@prisma/client"
import type { FastifyInstance, InjectOptions } from "fastify"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { env } from "./lib/env.js"
import { signAccessToken, signRefreshToken } from "./lib/jwt.js"
import { savePreview } from "./lib/preview-store.js"
import { CAPABILITIES } from "./modules/authorization/capabilities.js"
import { CourseAccessRepository } from "./modules/authorization/course-access.repository.js"
import { CloRepository } from "./modules/clos/clo.repository.js"
import { UserRepository } from "./modules/users/user.repository.js"
import {
  buildAppWithRoutes,
  isWrite,
  multipart,
  needsAdmin,
  newAddress,
  samples,
  urlOf,
  type SampleIds,
  type TableRoute,
} from "./test/route-table.js"

const db = vi.hoisted(() => ({ fault: (): Error => new Error("no fault set") }))
vi.mock("./db/prisma.js", () => {
  // Lazy like Prisma's own promises: the queries of a $transaction([...]) never run by themselves.
  const fail = () => {
    const run = () => Promise.reject(db.fault())
    return {
      then: (ok: never, no: never) => run().then(ok, no),
      catch: (no: never) => run().catch(no),
      finally: (end: never) => run().finally(end),
    }
  }
  const model = new Proxy({}, { get: () => fail })
  // prisma.user.findMany(), prisma.$transaction(), prisma.$queryRaw`` all end in the fault.
  const prisma = new Proxy(
    {},
    {
      get: (_, name) => (String(name).startsWith("$") ? fail : name === "then" ? undefined : model),
    },
  )
  return { prisma }
})
vi.mock("./lib/google.js", async (original) => ({
  ...(await original<typeof import("./lib/google.js")>()),
  verifyGoogleIdToken: async () => ({ sub: "g", email: "a@cmas.test", emailVerified: true }),
}))

const CALLER = "cl0000000000000000000caller"
const ids = Object.fromEntries(
  ["course", "clo", "objective", "activity", "student", "upload", "link", "user"].map((name) => [
    `${name}Id`,
    `cl000000000000000${name}`,
  ]),
) as SampleIds
const sampleFor = (route: TableRoute) => {
  const kind = route.key.includes("/scores/import") ? "SCORE" : "ROSTER"
  const preview = { fileName: "x.xlsx", okRows: 0, failedRows: 0, rejects: [], cells: [], add: [] }
  return samples({ ...ids, previewToken: savePreview(kind, ids.courseId, CALLER, preview) })[
    route.key
  ]!
}

let app: FastifyInstance
let routes: TableRoute[]
const address = newAddress()

beforeAll(async () => {
  ;({ app, routes } = await buildAppWithRoutes())
})
afterAll(async () => app.close())

const signIn = (role: "ADMIN" | "INSTRUCTOR") => {
  vi.spyOn(UserRepository.prototype, "findStanding").mockResolvedValue({
    role,
    isActive: true,
    status: "ACTIVE",
  })
}
beforeEach(() => {
  signIn("INSTRUCTOR")
  vi.spyOn(CourseAccessRepository.prototype, "scopeOf").mockResolvedValue({
    courseId: ids.courseId,
    teaches: true,
  })
})
afterEach(() => vi.restoreAllMocks())

/** What a database error says about the row that caused it. None of it may be sent. */
const SECRET = "65010001-secret-student"
const LEAK = new RegExp(`${SECRET}|prisma|invocation|\\bat .+:\\d+:\\d+|node_modules|FST_`, "i")

/** Null when the answer is right, else what is wrong with it, to read in the failure. */
function wrong(res: { statusCode: number; body: string }, ...allowed: number[]): string | null {
  const got = `${res.statusCode} ${res.body.slice(0, 160)}`
  if (!allowed.includes(res.statusCode)) return got
  let body: Record<string, unknown>
  try {
    body = JSON.parse(res.body) as Record<string, unknown>
  } catch {
    return `not JSON: ${got}`
  }
  const { success, message, ...rest } = body
  if (success !== false) return `success is not false: ${got}`
  if (typeof message !== "string" || !/[ก-๙]/.test(message)) return `message is not Thai: ${got}`
  if (Object.keys(rest).some((key) => key !== "errors")) return `extra fields: ${got}`
  if (LEAK.test(res.body)) return `leaks: ${got}`
  return null
}

async function signedInHeaders(route: TableRoute) {
  const role = needsAdmin(route) ? "ADMIN" : "INSTRUCTOR"
  signIn(role)
  return {
    authorization: `Bearer ${await signAccessToken({ sub: CALLER, role })}`,
    origin: env.CORS_ORIGIN,
    cookie: `cmas_rt=${await signRefreshToken({ sub: CALLER, role })}`,
  }
}

/** A signed-in request that is valid except for what `change` replaces. */
async function call(route: TableRoute, change: InjectOptions = {}) {
  const sample = sampleFor(route)
  const body = sample.file ? multipart(XLSX) : sample.json ? { payload: sample.json } : {}
  const { headers, ...rest } = change
  return app.inject({
    method: route.method,
    url: urlOf(route, sample, ids),
    remoteAddress: address(),
    ...body,
    ...rest,
    headers: {
      ...(await signedInHeaders(route)),
      ...("headers" in body && !("payload" in change) ? body.headers : {}),
      ...headers,
    },
  })
}

/** One after another: the role the access hook reads is shared. */
async function wrongAnswers(
  chosen: TableRoute[],
  run: (route: TableRoute) => Promise<{ statusCode: number; body: string }>,
  ...allowed: number[]
) {
  const bad: Record<string, string> = {}
  for (const route of chosen) {
    const problem = wrong(await run(route), ...allowed)
    if (problem) bad[route.key] = problem
  }
  return bad
}

describe("every route, when the request is refused", () => {
  it("401 with no token", async () => {
    const chosen = routes.filter((r) => r.access !== "public")
    const bare = (r: TableRoute) =>
      app.inject({ method: r.method, url: r.url, remoteAddress: address() })
    expect(chosen.length).toBeGreaterThan(80)
    expect(await wrongAnswers(chosen, bare, 401)).toEqual({})
  })

  it("404 for a course that is not there", async () => {
    vi.spyOn(CourseAccessRepository.prototype, "scopeOf").mockResolvedValue(null)
    const chosen = routes.filter(
      (r) => typeof r.access === "object" && CAPABILITIES[r.access.cap].scope === "course",
    )
    expect(chosen.length).toBeGreaterThan(60)
    expect(await wrongAnswers(chosen, (r) => call(r), 404)).toEqual({})
  })

  it("403 for a role without the capability", async () => {
    const chosen = routes.filter(needsAdmin)
    const asInstructor = async (r: TableRoute) => {
      const token = await signAccessToken({ sub: CALLER, role: "INSTRUCTOR" })
      signIn("INSTRUCTOR")
      return app.inject({
        method: r.method,
        url: r.url,
        remoteAddress: address(),
        headers: { authorization: `Bearer ${token}` },
      })
    }
    expect(await wrongAnswers(chosen, asInstructor, 403)).toEqual({})
  })

  it("429 past the rate limit", async () => {
    const limit = env.RATE_LIMIT_MAX
    env.RATE_LIMIT_MAX = 2
    // The refresh and the add-in's poll have the highest limits of their own.
    const highest = Math.max(env.AUTH_REFRESH_LIMIT_MAX, 300)
    const small = await buildAppWithRoutes().finally(() => (env.RATE_LIMIT_MAX = limit))
    try {
      const untilRefused = async (r: TableRoute) => {
        const remoteAddress = address()
        // Unauthenticated, so no handler runs; a route with a limit of its own allows more than 2.
        for (let n = 0; ; n++) {
          const res = await small.app.inject({ method: r.method, url: r.url, remoteAddress })
          if (res.statusCode === 429 || n > highest) return res
        }
      }
      expect(await wrongAnswers(small.routes, untilRefused, 429)).toEqual({})
    } finally {
      await small.app.close()
    }
  })
})

describe("every route that takes a body, when the body is broken", () => {
  const json = { "content-type": "application/json" }
  const cases: [string, number, InjectOptions][] = [
    ["JSON that does not parse", 400, { payload: '{"a":', headers: json }],
    ["an empty JSON body", 400, { payload: "", headers: json }],
    ["a prototype-poisoning key", 400, { payload: '{"__proto__":{"a":1}}', headers: json }],
    [
      "a content type nobody reads",
      415,
      { payload: "<a/>", headers: { "content-type": "text/xml" } },
    ],
    ["a body over the size limit", 413, { payload: `"${"x".repeat(1024 * 1024)}"`, headers: json }],
  ]
  it.each(cases)("%s: %i", async (_name, status, change) => {
    const chosen = routes.filter(isWrite)
    expect(chosen.length).toBeGreaterThan(40)
    expect(await wrongAnswers(chosen, (r) => call(r, change), status)).toEqual({})
  })
})

const XLSX = Buffer.from("PK\u0003\u0004 not really a workbook")

describe("both upload routes, when the file is wrong", () => {
  const boundary = { "content-type": "multipart/form-data; boundary=b" }
  const cases: [string, number, InjectOptions][] = [
    ["text named .xlsx", 400, multipart(Buffer.from("a,b\n1,2"))],
    ["a zip that is no workbook", 400, multipart(XLSX)],
    ["another extension", 400, multipart(Buffer.from("%PDF-1.7"), "scores.pdf")],
    ["an empty file", 400, multipart(Buffer.alloc(0))],
    ["over 10 MB", 400, multipart(Buffer.alloc(10 * 1024 * 1024 + 1))],
    ["JSON instead of a file", 400, { payload: { a: 1 } }],
    ["a form with no file", 400, { payload: "--b--\r\n", headers: boundary }],
    ["a form cut off in the middle", 400, { payload: "--b\r\nContent-Disp", headers: boundary }],
    [
      "a file cut off in the middle",
      400,
      {
        payload: '--b\r\nContent-Disposition: form-data; name="file"; filename="x.xlsx"\r\n\r\nPK',
        headers: boundary,
      },
    ],
    [
      "a form with no boundary",
      400,
      { payload: "x", headers: { "content-type": "multipart/form-data" } },
    ],
  ]
  it.each(cases)("%s: %i", async (_name, status, change) => {
    const chosen = routes.filter((r) => sampleFor(r).file)
    expect(chosen).toHaveLength(2)
    expect(await wrongAnswers(chosen, (r) => call(r, change), status)).toEqual({})
  })
})

describe("every route, when the database refuses", () => {
  const known = (code: string) =>
    new Prisma.PrismaClientKnownRequestError(
      `Invalid \`prisma.student.create()\` invocation: ${SECRET}`,
      { code, clientVersion: "6", meta: { target: [SECRET] } },
    )
  const cases: [string, number, () => Error][] = [
    ["a row that is already there (P2002)", 409, () => known("P2002")],
    ["a row that is gone (P2025)", 404, () => known("P2025")],
    ["any other known error", 500, () => known("P2003")],
    [
      "an error with no code",
      500,
      () =>
        new Prisma.PrismaClientUnknownRequestError(`Invalid \`prisma\` invocation: ${SECRET}`, {
          clientVersion: "6",
        }),
    ],
    [
      "a query Prisma will not send",
      500,
      () => new Prisma.PrismaClientValidationError(`Argument: ${SECRET}`, { clientVersion: "6" }),
    ],
    ["a bug of our own", 500, () => new TypeError(`cannot read ${SECRET}`)],
  ]
  it.each(cases)("%s: %i", async (_name, status, fault) => {
    db.fault = fault
    const chosen = routes.filter((r) => !sampleFor(r).noDatabase && !sampleFor(r).file)
    expect(chosen.length).toBeGreaterThan(80)
    expect(await wrongAnswers(chosen, (r) => call(r), status)).toEqual({})
  })
})

describe("a business rule refuses (422)", () => {
  it("answers in the same shape, with what the caller has to confirm", async () => {
    const impact = { objectives: 1, criteria: 1 }
    vi.spyOn(CloRepository.prototype, "deleteImpact").mockResolvedValue(impact as never)
    const route = routes.find((r) => r.key === "DELETE /clos/:cloId")!
    const res = await call(route, { url: route.url.replace(":cloId", ids.cloId) }) // no ?confirm
    expect(wrong(res, 422)).toBeNull()
    expect(res.json()).toMatchObject({ errors: impact })
  })

  it("every refusal written in the code is in Thai", () => {
    // A rule needs its own data to be refused, so not every message can be reached from here.
    const files = readdirSync(new URL(".", import.meta.url), { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
      .map((f) => f.replaceAll("\\", "/"))
    const thrown =
      /new (?:BadRequest|Forbidden|NotFound|Conflict|BusinessRule)Error\(\s*(["'`])([\s\S]*?)\1/g
    const messages = files.flatMap((f) =>
      [...readFileSync(new URL(f, import.meta.url), "utf8").matchAll(thrown)].map(
        (m) => `${f}: ${m[2]}`,
      ),
    )
    expect(messages.length).toBeGreaterThan(30)
    expect(messages.filter((m) => !/[ก-๙]/.test(m))).toEqual([])
  })
})

describe("a request no route takes", () => {
  const get = (url: string, method: "GET" | "PUT" = "GET") =>
    app.inject({ method, url, remoteAddress: address() })

  it.each([
    ["an unknown address", "/api/v1/nothing-here", 404],
    ["an address outside the API", "/wp-login.php", 404],
    ["a broken % code", "/api/v1/courses/%E0%A4%A", 400],
    ["an id longer than any id", `/api/v1/courses/${"a".repeat(500)}`, 404],
  ])("%s", async (_name, url, status) => {
    expect(wrong(await get(url), status)).toBeNull()
  })

  it("a method the address does not have", async () => {
    expect(wrong(await get("/api/v1/health", "PUT"), 404)).toBeNull()
  })

  // These never become a request, so inject() cannot send them.
  it.each([
    ["not HTTP at all", "hello\r\n\r\n", 400],
    [
      "headers over the limit",
      `GET / HTTP/1.1\r\nHost: x\r\nA: ${"a".repeat(20_000)}\r\n\r\n`,
      431,
    ],
  ])("%s", async (_name, bytes, status) => {
    if (!app.server.listening) await app.listen({ port: 0, host: "127.0.0.1" })
    const { port } = app.server.address() as AddressInfo
    const text = await new Promise<string>((resolve, reject) => {
      let all = ""
      const socket = connect(port, "127.0.0.1", () => socket.write(bytes))
      socket.on("data", (chunk) => (all += chunk.toString()))
      socket.on("close", () => resolve(all))
      socket.on("error", (e) => (all ? resolve(all) : reject(e)))
    })
    const [head = "", body = ""] = text.split("\r\n\r\n")
    expect(wrong({ statusCode: Number(head.split(" ")[1]), body }, status)).toBeNull()
  })
})

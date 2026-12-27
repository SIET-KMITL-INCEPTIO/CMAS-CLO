/**
 * #190: with no database, every route answers 503 with Retry-After — never 500,
 * and never a hang. No database is needed, and none can be reached: the client
 * points at a closed local port, so the errors are the ones Prisma really throws.
 * (A hand-written P1001 hid the bug: the real error usually carries no code.)
 */
import { PrismaClient } from "@prisma/client"
import Fastify, { type FastifyInstance } from "fastify"
import * as XLSX from "xlsx"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { env } from "./lib/env.js"
import { NAME_HEADER, STUDENT_CODE_HEADER } from "./lib/excel.js"
import { signAccessToken, signRefreshToken } from "./lib/jwt.js"
import { savePreview } from "./lib/preview-store.js"
import { errorHandler } from "./middlewares/error-handler.middleware.js"
import { CourseAccessRepository } from "./modules/authorization/course-access.repository.js"
import { UserRepository } from "./modules/users/user.repository.js"
import { fakePostgres, type Loss } from "./test/fake-postgres.js"
import {
  buildAppWithRoutes,
  multipart,
  needsAdmin,
  newAddress,
  samples,
  urlOf,
  type SampleIds,
  type TableRoute,
} from "./test/route-table.js"

vi.mock("./db/prisma.js", async () => {
  const { PrismaClient } = await import("@prisma/client")
  // Port 1 is reserved and nothing listens on it.
  return { prisma: new PrismaClient({ datasourceUrl: "postgresql://x:x@127.0.0.1:1/none" }) }
})
// Google is never called: the token is taken as good, so sign-in goes on to the database.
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
  const previewToken = savePreview(kind, ids.courseId, CALLER, preview)
  return samples({ ...ids, previewToken })[route.key]!
}

const sheet = XLSX.utils.book_new()
XLSX.utils.book_append_sheet(
  sheet,
  XLSX.utils.aoa_to_sheet([
    [STUDENT_CODE_HEADER, NAME_HEADER],
    ["1", "ก"],
  ]),
)
const xlsx = XLSX.write(sheet, { type: "buffer", bookType: "xlsx" }) as Buffer

/** A route that has not answered by then is named, instead of the whole test timing out. */
const HANG_MS = 15_000
let app: FastifyInstance
let routes: TableRoute[]
const address = newAddress()

beforeAll(async () => {
  ;({ app, routes } = await buildAppWithRoutes())
})
afterEach(() => vi.restoreAllMocks())
afterAll(async () => app.close())

async function call(route: TableRoute) {
  const sample = sampleFor(route)
  const role = needsAdmin(route) ? "ADMIN" : "INSTRUCTOR"
  const headers = {
    authorization: `Bearer ${await signAccessToken({ sub: CALLER, role })}`,
    origin: env.CORS_ORIGIN,
    cookie: `cmas_rt=${await signRefreshToken({ sub: CALLER, role })}`,
  }
  const body = sample.file ? multipart(xlsx) : sample.json ? { payload: sample.json } : {}
  let timer: NodeJS.Timeout | undefined
  const hang = new Promise<string>((resolve) => {
    timer = setTimeout(() => resolve("no answer"), HANG_MS)
  })
  const answer = app
    .inject({
      method: route.method,
      url: urlOf(route, sample, ids),
      remoteAddress: address(),
      ...body,
      headers: { ...headers, ...("headers" in body ? body.headers : {}) },
    })
    .then((res) => {
      const busy = res.statusCode === 503 && Number(res.headers["retry-after"]) > 0
      const { success, message } = res.json<{ success?: boolean; message?: string }>()
      const clean = success === false && /ไม่ว่าง.*ลองใหม่/.test(message ?? "")
      return busy && clean ? "503" : `${res.statusCode} ${res.body.slice(0, 120)}`
    })
  return Promise.race([answer, hang]).finally(() => clearTimeout(timer))
}

/** Calls them together (each waits ~2 s for the connection on Windows) and lists every wrong answer. */
async function wrongAnswers(chosen: TableRoute[]) {
  const answers = await Promise.all(chosen.map(async (r) => [r.key, await call(r)] as const))
  return answers.filter(([, answer]) => answer !== "503")
}

describe("the database is unreachable", () => {
  it("every route that needs it answers 503 with Retry-After", async () => {
    // A public route with no query of its own (health, the add-in's version) still works.
    const chosen = routes.filter((r) => r.access !== "public" || !sampleFor(r).noDatabase)
    expect(chosen.length).toBeGreaterThan(85)
    expect(await wrongAnswers(chosen)).toEqual([])
  }, 60_000)

  it("so does every handler, when it goes away after the access check", async () => {
    // Above, a signed-in route stops at the access hook. Here the hook gets its
    // answers, so what runs into the dead database is the route's own code.
    const standing = vi.spyOn(UserRepository.prototype, "findStanding")
    vi.spyOn(CourseAccessRepository.prototype, "scopeOf").mockResolvedValue({
      courseId: ids.courseId,
      teaches: true,
    })
    const chosen = routes.filter((r) => !sampleFor(r).noDatabase)
    expect(chosen.length).toBeGreaterThan(85)

    standing.mockResolvedValue({ role: "INSTRUCTOR", isActive: true, status: "ACTIVE" })
    const asInstructor = await wrongAnswers(chosen.filter((r) => !needsAdmin(r)))
    standing.mockResolvedValue({ role: "ADMIN", isActive: true, status: "ACTIVE" })
    const asAdmin = await wrongAnswers(chosen.filter(needsAdmin))
    expect([...asInstructor, ...asAdmin]).toEqual([])
  }, 60_000)
})

describe("the database goes away during a request", { timeout: 20_000 }, () => {
  const work: Record<string, (db: PrismaClient) => Promise<unknown>> = {
    "a query": (db) => db.user.count(),
    "a raw query": (db) => db.$queryRaw`SELECT 1`,
    "a transaction": (db) => db.$transaction((tx) => tx.user.count()),
    "a raw query in a transaction": (db) => db.$transaction((tx) => tx.$queryRaw`SELECT 1`),
  }
  const cases = (["cut", "shutdown"] as Loss[]).flatMap((loss) =>
    Object.keys(work).map((name) => [loss, name] as const),
  )

  async function answerTo(url: string, run: (db: PrismaClient) => Promise<unknown>) {
    const db = new PrismaClient({ datasourceUrl: url })
    const probe = Fastify()
    probe.setErrorHandler(errorHandler)
    probe.get("/x", () => run(db))
    try {
      return await probe.inject({ method: "GET", url: "/x" })
    } finally {
      await probe.close()
      await db.$disconnect()
    }
  }

  it.each(cases)("%s in the middle of %s: 503", async (loss, name) => {
    const server = await fakePostgres(loss)
    try {
      const res = await answerTo(server.url, work[name]!)
      expect(res.statusCode).toBe(503)
      expect(Number(res.headers["retry-after"])).toBeGreaterThan(0)
    } finally {
      await server.close()
    }
  })

  it("no free connection to begin a transaction on: 503", async () => {
    const server = await fakePostgres("cut")
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    try {
      const res = await answerTo(server.url, async (db) => {
        let began = () => {}
        const holding = new Promise<void>((resolve) => (began = resolve))
        // The one connection this pool has.
        const first = db.$transaction(async () => {
          began()
          await held
        })
        await holding
        await db
          .$transaction((tx) => tx.user.count(), { maxWait: 100 })
          .finally(() => {
            release()
            return first
          })
      })
      expect(res.statusCode).toBe(503)
    } finally {
      release()
      await server.close()
    }
  })
})

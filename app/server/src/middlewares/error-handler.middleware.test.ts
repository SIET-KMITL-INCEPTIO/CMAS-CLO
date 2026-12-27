/** #133: a full connection pool is "try again", not "broken"; and no Prisma message leaves the server. */
import { afterEach, describe, expect, it } from "vitest"
import Fastify, { type FastifyInstance } from "fastify"
import { Prisma } from "@prisma/client"
import { errorHandler } from "./error-handler.middleware.js"

let app: FastifyInstance
afterEach(async () => app.close())

/** The reply to a route that throws `err`, and everything the server logged meanwhile. */
async function answer(err: Error) {
  const lines: string[] = []
  app = Fastify({ logger: { stream: { write: (line: string) => void lines.push(line) } } })
  app.setErrorHandler(errorHandler)
  app.get("/x", async () => {
    throw err
  })
  const res = await app.inject({ method: "GET", url: "/x" })
  return { res, log: lines.join("") }
}
const v = { clientVersion: "6" }
const known = (code: string) =>
  new Prisma.PrismaClientKnownRequestError("secret-row-value", { code, ...v })
const EMAX =
  "secret-row-value FATAL: (EMAXCONNSESSION) max clients reached in session mode - max clients are limited to pool_size: 15"

describe("no database connection", () => {
  it.each([
    ["the pooler is full, at start-up", new Prisma.PrismaClientInitializationError(EMAX, "6")],
    ["the pooler is full, mid-query", new Prisma.PrismaClientUnknownRequestError(EMAX, v)],
    ["the database is unreachable", new Prisma.PrismaClientInitializationError("x", "6", "P1001")],
    ["our own pool timed out", known("P2024")],
    ["too many connections", known("P2037")],
  ])("%s: 503, Thai, with when to retry", async (_name, err) => {
    const { res, log } = await answer(err)
    expect(res.statusCode).toBe(503)
    expect(res.json()).toEqual({
      success: false,
      message: expect.stringMatching(/ไม่ว่าง.*ลองใหม่/),
    })
    expect(Number(res.headers["retry-after"])).toBeGreaterThan(0)
    expect(log).toContain("no database connection")
    expect(res.body + log).not.toMatch(/secret-row-value|EMAXCONN/)
  })
})

describe("anything else stays what it was", () => {
  it("another Prisma error is a 500, its message neither sent nor logged", async () => {
    const { res, log } = await answer(known("P2010"))
    expect(res.statusCode).toBe(500)
    expect(res.body + log).not.toContain("secret-row-value")
  })

  it("a transaction that ran too long is a 500: trying again would not help", async () => {
    const err = new Prisma.PrismaClientKnownRequestError("Transaction already closed", {
      code: "P2028",
      ...v,
    })
    expect((await answer(err)).res.statusCode).toBe(500)
  })

  it("our own error that mentions the words is a 500, not a busy database", async () => {
    expect((await answer(new Error("max clients reached"))).res.statusCode).toBe(500)
  })
})

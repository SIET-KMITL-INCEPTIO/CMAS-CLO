/** S-5: imports are counted per person, and against the per-IP ceiling like any request. */
import { afterEach, describe, expect, it } from "vitest"
import Fastify, { type FastifyInstance } from "fastify"
import rateLimit from "@fastify/rate-limit"
import { errorHandler } from "./error-handler.middleware.js"
import { importLimit } from "./rate-limit.js"

let app: FastifyInstance
afterEach(async () => app.close())

async function build(perIp: number) {
  app = Fastify()
  await app.register(rateLimit, { max: perIp, timeWindow: "1 minute" })
  app.setErrorHandler(errorHandler)
  // Stands in for the access hook, which sets userId before a route's own preHandler.
  app.addHook("preHandler", async (req) => {
    req.userId = String(req.headers["x-user"])
  })
  app.post("/import", { preHandler: importLimit(app) }, async () => ({ ok: true }))
}
let n = 0
/** A new Authorization value every time, as a caller dodging a header-keyed limit would send. */
const send = async (user: string, times: number) => {
  const out = []
  for (let i = 0; i < times; i++)
    out.push(
      await app.inject({
        method: "POST",
        url: "/import",
        headers: { "x-user": user, authorization: `Bearer ${n++}` },
      }),
    )
  return out
}
const codes = (rs: { statusCode: number }[]) => rs.map((r) => r.statusCode)

describe("importLimit", () => {
  it("allows 10 a minute per person; a new token does not open a new bucket", async () => {
    await build(1000)
    const mine = await send("a", 11)
    expect(codes(mine)).toEqual([...Array(10).fill(200), 429])
    expect(mine[10]!.json().message).toMatch(/ส่งคำขอถี่เกินไป/)
    expect(Number(mine[10]!.headers["retry-after"])).toBeGreaterThan(0)
    expect(codes(await send("b", 1))).toEqual([200]) // a colleague behind the same IP
  })

  it("still counts against the per-IP ceiling", async () => {
    await build(3)
    expect(codes([...(await send("a", 2)), ...(await send("b", 2))])).toEqual([200, 200, 200, 429])
  })
})

/** FR-04 · #174: failed sign-ins are limited per IP; a campus full of successful ones is not. */
import { afterEach, describe, expect, it } from "vitest"
import Fastify, { type FastifyInstance } from "fastify"
import rateLimit from "@fastify/rate-limit"
import { errorHandler } from "./error-handler.middleware.js"
import { failureLimit } from "./rate-limit.js"

let app: FastifyInstance
afterEach(async () => app.close())

async function build() {
  app = Fastify()
  await app.register(rateLimit, { max: 1000, timeWindow: "1 minute" })
  app.setErrorHandler(errorHandler)
  const failures = failureLimit(app, 5, "15 minutes")
  for (const url of ["/google", "/verify"])
    app.post<{ Body: { status: number } }>(url, { ...failures }, async (req, reply) =>
      reply.status(req.body.status).send({}),
    )
}
const send = (status: number, url = "/google", remoteAddress = "10.0.0.7") =>
  app.inject({ method: "POST", url, payload: { status }, remoteAddress })

describe("failureLimit", () => {
  it("lets any number of colleagues sign in from one IP", async () => {
    await build()
    for (let i = 0; i < 40; i++) expect((await send(200)).statusCode).toBe(200)
  })

  it("stops the sixth try after five failures, over both routes together", async () => {
    await build()
    for (let i = 0; i < 5; i++)
      expect((await send(401, i % 2 ? "/google" : "/verify")).statusCode).toBe(401)
    const stopped = await send(200)
    expect(stopped.statusCode).toBe(429)
    expect(stopped.json().message).toMatch(/ส่งคำขอถี่เกินไป/)
    expect(Number(stopped.headers["retry-after"])).toBeGreaterThan(0)
    expect((await send(200, "/google", "10.0.0.8")).statusCode).toBe(200) // another IP
  })

  it("does not count our own failures (5xx)", async () => {
    await build()
    for (let i = 0; i < 6; i++) await send(503)
    expect((await send(200)).statusCode).toBe(200)
  })
})

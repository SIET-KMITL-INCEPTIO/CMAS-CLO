/**
 * Two buckets per IP for the global rate limit (app.ts): the web app's, and the Excel
 * add-in's. A score workbook polls on its own every few seconds, and a campus puts many
 * instructors behind one IP; in a single bucket a room of open workbooks would use up the
 * web app's budget and every page would answer 429.
 *
 * Still keyed by IP, never by the token itself: a key taken from a header the caller
 * writes could be changed on every request to dodge the limit. A forged "cmasx_" header
 * only moves that caller into the Excel bucket, which is limited too.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify"
import { EXCEL_TOKEN_PREFIX } from "../modules/excel/excel.service.js"

const EXCEL_BUCKET = "excel:"

export const rateLimitKey = (req: FastifyRequest): string =>
  req.headers.authorization?.startsWith(`Bearer ${EXCEL_TOKEN_PREFIX}`)
    ? EXCEL_BUCKET + req.ip
    : req.ip

export const rateLimitMax =
  (web: number, excel: number) =>
  (_req: FastifyRequest, key: string): number =>
    key.startsWith(EXCEL_BUCKET) ? excel : web

/** Answered by the error handler like every other 429. */
class TooManyRequestsError extends Error {
  readonly statusCode = 429
}

/**
 * FR-04: failed sign-ins per IP. Only failures count: a department signing in from
 * one campus IP is many successes, while guessing is nothing but failures. One
 * bucket for every route the returned hooks are put on, on top of the per-IP ceiling.
 */
export function failureLimit(app: FastifyInstance, max: number, timeWindow: string) {
  const bucket = app.createRateLimit({ max, timeWindow, keyGenerator: (req) => req.ip })
  return {
    preHandler: async (req: FastifyRequest, reply: FastifyReply) => {
      const seen = await bucket(req, { increment: false })
      if (seen.isAllowed || seen.remaining > 0) return
      reply.header("retry-after", seen.ttlInSeconds)
      throw new TooManyRequestsError("sign-in failure limit")
    },
    // onSend, not onResponse: counted before the caller can send the next guess.
    onSend: async (req: FastifyRequest, reply: FastifyReply) => {
      const s = reply.statusCode
      if (s >= 400 && s < 500 && s !== 429) await bucket(req)
    },
  }
}

/**
 * S-5: an import parses up to 10 MB in memory — 10 a minute per person. A route
 * preHandler, so it runs after the access hook and counts by the user id read
 * there. It used to be `config.rateLimit` keyed by the Authorization header,
 * which replaced the per-IP ceiling for these routes and opened a fresh bucket
 * for every new header value; now an import counts against both.
 */
export function importLimit(app: FastifyInstance) {
  const count = app.createRateLimit({
    max: 10,
    timeWindow: "1 minute",
    keyGenerator: (req: FastifyRequest) => req.userId!,
  })
  return async (req: FastifyRequest, reply: FastifyReply) => {
    const seen = await count(req)
    if (seen.isAllowed || !seen.isExceeded) return
    reply.header("retry-after", seen.ttlInSeconds)
    throw new TooManyRequestsError("import limit")
  }
}

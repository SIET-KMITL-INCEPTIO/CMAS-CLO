/**
 * Every thrown error becomes one response shape (S-3), and nothing a user
 * typed reaches the log (S-4).
 *
 * Why the log is so thin: a Prisma error message quotes the values that hit a
 * constraint — a student code, a name — and pino would write them to stdout
 * on every failed request (NFR-08). So only the error's name and code are
 * logged; pino adds the request id, which is enough to find the request.
 */
import type { FastifyError, FastifyReply, FastifyRequest } from "fastify"
import { ZodError } from "zod"
import { Prisma } from "@prisma/client"
import { AppError } from "../lib/errors.js"
import { env } from "../lib/env.js"
import { CourseNotFoundError } from "../modules/authorization/authorization.service.js"
import {
  BAD_INPUT,
  badRequest,
  conflict,
  notFound,
  serverError,
  unavailable,
} from "../lib/response.js"

/** The framework's own 4xx, in Thai with what to do (NFR-10). */
function clientErrorText(status: number) {
  if (status === 413) return "ไฟล์หรือข้อมูลที่ส่งมีขนาดใหญ่เกินไป — ลดขนาดแล้วลองใหม่"
  if (status === 429) return "ส่งคำขอถี่เกินไป — รอสักครู่แล้วลองใหม่"
  if (status === 415 || status === 400) return BAD_INPUT
  return "คำขอนี้ทำไม่ได้ — โหลดหน้าใหม่แล้วลองอีกครั้ง"
}

/**
 * No database connection to be had: unreachable (P1001, P1002), dropped (P1017),
 * too many connections (P2037), or our own pool still full after its wait (P2024).
 */
const NO_CONNECTION = new Set(["P1001", "P1002", "P1017", "P2024", "P2037"])

/**
 * #133: Supabase's session pooler takes 15 clients in all; the next one is refused with
 * EMAXCONNSESSION. Prisma has no code for that, so its message is read here — read, never
 * logged or sent, as it can carry row values.
 */
function isDatabaseBusy(err: Error) {
  if (!err.name.startsWith("PrismaClient")) return false
  const code = prismaCode(err)
  return (
    (code !== null && NO_CONNECTION.has(code)) || /EMAXCONN|max clients reached/i.test(err.message)
  )
}

/** Request errors carry `code`, start-up errors `errorCode`. */
function prismaCode(err: Error): string | null {
  const { code, errorCode } = err as { code?: unknown; errorCode?: unknown }
  return typeof code === "string" ? code : typeof errorCode === "string" ? errorCode : null
}

export function errorHandler(
  err: FastifyError | Error,
  request: FastifyRequest,
  reply: FastifyReply,
) {
  // Same body for "no such course" and "not your course" (A-13).
  if (err instanceof CourseNotFoundError) return notFound(reply, err.message)

  if (err instanceof AppError) {
    return reply.status(err.statusCode).send({
      success: false,
      message: err.message,
      ...(err.errors !== undefined ? { errors: err.errors } : {}),
    })
  }

  if (err instanceof ZodError) return badRequest(reply, err.flatten())

  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === "P2002") return conflict(reply, "ข้อมูลนี้มีอยู่แล้ว")
    if (err.code === "P2025") return notFound(reply, "ไม่พบข้อมูลที่ระบุ")
  }

  // Fastify's own 4xx (bad JSON, body too large, rate limit 429, ...) keep
  // their status. Their messages are the framework's, not the user's input.
  const status = (err as FastifyError).statusCode
  if (typeof status === "number" && status >= 400 && status < 500) {
    return reply.status(status).send({ success: false, message: clientErrorText(status) })
  }

  if (isDatabaseBusy(err)) {
    request.log.error({ err: { name: err.name, code: prismaCode(err) } }, "no database connection")
    return unavailable(reply, 5)
  }

  const isPrisma = err.name.startsWith("PrismaClient")
  request.log.error(
    {
      err: {
        name: err.name,
        code: (err as { code?: unknown }).code ?? null,
        // A bug in our own code needs its stack to be found. Only on a
        // developer's machine, and never for Prisma, whose message carries row values.
        stack: env.NODE_ENV === "development" && !isPrisma ? err.stack : undefined,
      },
    },
    "unhandled error",
  )
  return serverError(reply)
}

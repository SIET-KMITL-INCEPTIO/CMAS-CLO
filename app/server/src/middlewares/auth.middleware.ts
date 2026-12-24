/**
 * Authentication ("authMiddleware" in the docs) — verify the token, then
 * RE-READ the live User row.
 *
 * The second half used to be tenantMiddleware's job (it resolved a Membership
 * to get the role). Single-tenant killed the Membership table but not the
 * reason for the round trip: the JWT's role claim is a 15-minute-old snapshot,
 * so trusting it means a demoted or deactivated account keeps its access for
 * up to 15 minutes. One indexed lookup at 10-50 concurrent instructors
 * (SRS §2.2) is invisible — do not cache it until a profile says otherwise.
 *
 * Two steps, so access.middleware can look the course up while the User row is
 * being read (NFR-01). Neither is authentication on its own: `identify` only
 * says who the token claims to be, and nothing may act on that until
 * `readStanding` has answered.
 */
import type { FastifyRequest } from "fastify"
import { verifyAccessToken } from "../lib/jwt.js"
import { ExcelLinkRepository } from "../modules/excel/excel-link.repository.js"
import { EXCEL_TOKEN_PREFIX } from "../modules/excel/excel.service.js"
import { UserRepository } from "../modules/users/user.repository.js"

declare module "fastify" {
  interface FastifyRequest {
    userId?: string
    /** Read from the live User row (readStanding), never from the token. */
    userRole?: "ADMIN" | "INSTRUCTOR"
    /**
     * Set only when the caller is the Excel add-in: the ONE course its token
     * was approved for. access.middleware then allows score routes of that
     * course and nothing else (excelTokenAllows).
     */
    excelCourseId?: string
  }
}

const excelLinks = new ExcelLinkRepository()
const users = new UserRepository()

/** Step 1: whose token this is, or null when it is missing, forged, revoked or expired. */
export async function identify(request: FastifyRequest): Promise<string | null> {
  const header = request.headers.authorization
  const token = header?.startsWith("Bearer ") ? header.slice(7) : undefined
  if (!token) return null

  if (token.startsWith(EXCEL_TOKEN_PREFIX)) {
    // An add-in token: unknown, revoked and expired all read the same.
    const link = await excelLinks.findLive(token)
    if (!link) return null
    request.excelCourseId = link.courseId
    await excelLinks
      .touch(link.id)
      .catch((e: Error) =>
        request.log.error({ err: { name: e.name } }, "could not touch ExcelLink"),
      )
    return link.userId
  }
  try {
    // Access tokens only: a refresh token is rejected here (S-1).
    return (await verifyAccessToken(token)).sub
  } catch {
    return null
  }
}

/**
 * Step 2: the caller's live role, or null when the account may not be used.
 * One answer for "no such user", "deactivated" and "not approved yet" —
 * distinguishing them tells a caller which user ids are real (FR-03). An
 * account an ADMIN moves back to PENDING loses access on its next request.
 */
export async function readStanding(userId: string): Promise<"ADMIN" | "INSTRUCTOR" | null> {
  const user = await users.findStanding(userId)
  return user && user.isActive && user.status === "ACTIVE" ? user.role : null
}

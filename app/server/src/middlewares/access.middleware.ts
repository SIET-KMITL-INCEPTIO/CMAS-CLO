/**
 * One gate for every route (A-6, A-7).
 *
 * Each route declares who may call it in `config.access`:
 *
 *   "public"          no token (health, the login route itself)
 *   "authenticated"   any signed-in, active account (e.g. "my profile")
 *   { cap }           a capability from authorization/capabilities.ts
 *
 * app.ts refuses to start if a route declares nothing, so "forgot the
 * permission check" is a boot error instead of an open endpoint. The check
 * runs as a preHandler, in the order A-7 fixes: rate limit (onRequest) →
 * the token → the live User row (beside the course lookup) → authorize() → the
 * handler parses its body.
 */
import type { FastifyReply, FastifyRequest, RouteOptions } from "fastify"
import { z } from "zod"
import { ForbiddenError, NotFoundError } from "../lib/errors.js"
import { AuthEventRepository } from "../modules/users/auth-event.repository.js"
import { unauthorized } from "../lib/response.js"
import { identify, readStanding } from "./auth.middleware.js"
import {
  authorize,
  CourseNotFoundError,
  findCourseScope,
  LEAF_PARAMS,
  type ScopeParam,
} from "../modules/authorization/authorization.service.js"
import {
  CAPABILITIES,
  isCapability,
  type Capability,
} from "../modules/authorization/capabilities.js"

export type RouteAccess = "public" | "authenticated" | { cap: Capability }

declare module "fastify" {
  interface FastifyContextConfig {
    access?: RouteAccess
    /**
     * A web-app session only: the Excel add-in's token is refused (404) even
     * where its capability would allow it, e.g. approving a new add-in code,
     * so one token can never mint the next.
     */
    webSessionOnly?: boolean
  }
  interface FastifyRequest {
    /** The course a course-capability route was authorized against: from :courseId or found from a leaf id (A-3). */
    courseId?: string
  }
}

const authEvents = new AuthEventRepository()
const COURSE_PARAM = ":courseId"
const hasParam = (url: string, name: string) => new RegExp(`:${name}(?:/|$)`).test(url)
/** A course capability needs a path param the course can be found from. */
const scopesACourse = (url: string) =>
  url.includes(COURSE_PARAM) || LEAF_PARAMS.some((p) => hasParam(url, p))

/** @fastify/cors answers preflight on its own route. It carries no credentials and returns no data. */
const isCorsPreflight = (method: unknown, url: string | undefined) =>
  method === "OPTIONS" && url === "*"
const courseIdSchema = z.cuid()

/** onRoute hook: reject a route at registration if its access is missing or impossible. */
export function assertRouteDeclaresAccess(route: RouteOptions): void {
  const where = `${String(route.method)} ${route.url}`
  const access = (route.config as { access?: RouteAccess } | undefined)?.access

  if (isCorsPreflight(route.method, route.url)) return
  if (access === undefined) {
    throw new Error(`${where} has no config.access — declare "public", "authenticated" or { cap }`)
  }
  if (access === "public" || access === "authenticated") return
  if (!isCapability(access.cap))
    throw new Error(`${where} declares unknown capability "${access.cap}"`)

  // A leaf route (/clos/:cloId, ...) finds its course through resolveCourseId (A-3).
  if (CAPABILITIES[access.cap].scope === "course" && !scopesACourse(route.url)) {
    throw new Error(
      `${where} declares course capability "${access.cap}" but has no ${COURSE_PARAM} or leaf id`,
    )
  }
}

/** The id the course is found from: :courseId, else the first leaf param. Null when it is malformed. */
function scopeParam(params: Record<string, unknown>): { param: ScopeParam; id: string } | null {
  const param = ("courseId" in params ? "courseId" : LEAF_PARAMS.find((p) => p in params)) ?? null
  if (!param) return null
  const parsed = courseIdSchema.safeParse(params[param])
  return parsed.success ? { param, id: parsed.data } : null
}

export async function accessHook(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const access = request.routeOptions.config.access

  // Only Fastify's own not-found handler gets here without a declaration:
  // every registered route was checked by assertRouteDeclaresAccess.
  if (access === undefined) {
    if (request.is404 || isCorsPreflight(request.method, request.routeOptions.url)) return
    throw new Error(`Route ${request.routeOptions.url ?? request.url} has no access declaration`)
  }
  if (access === "public") return

  const userId = await identify(request)
  if (!userId) return void unauthorized(reply)

  const excelCourseId = request.excelCourseId
  // Decided before anything is looked up, so an add-in token learns nothing
  // about routes it may not call: every refusal is the same 404.
  const refused =
    excelCourseId !== undefined &&
    (request.routeOptions.config.webSessionOnly || !excelTokenAllows(access, excelCourseId, null))
  const needsCourse = access !== "authenticated" && CAPABILITIES[access.cap].scope === "course"
  const from =
    needsCourse && !refused ? scopeParam(request.params as Record<string, unknown>) : null

  // NFR-01: the User row and the course are read side by side. Nothing is
  // decided from the course until the account has been checked, so a caller who
  // may not sign in gets the same 401 whatever the course is.
  const [role, scope] = await Promise.all([
    readStanding(userId),
    from ? findCourseScope(from.param, from.id, userId) : null,
  ])
  if (!role) return void unauthorized(reply)
  request.userId = userId
  request.userRole = role

  if (refused) throw new NotFoundError()
  if (access === "authenticated") return

  // Malformed, missing and foreign ids all end alike (A-13).
  if (needsCourse && !scope) throw new CourseNotFoundError()
  const courseId = scope?.courseId ?? null
  if (excelCourseId && !excelTokenAllows(access, excelCourseId, courseId))
    throw new CourseNotFoundError()

  // ADMIN sees every course; anyone else the ones they teach (canSeeCourse, answered above).
  const sees = async () => role === "ADMIN" || scope?.teaches === true
  try {
    await authorize(access.cap, courseId, { userId, role }, sees)
  } catch (err) {
    // S-10 / FR-22b: a refusal leaves a trace, so the permission matrix can be audited.
    // Only the 403 is recorded; a 404 is "no such course" as far as anyone may know.
    if (err instanceof ForbiddenError) {
      const detail = `${access.cap}${courseId ? ` course=${courseId}` : ""}`
      await authEvents
        .record(userId, userId, "DENY", detail)
        .catch((e: Error) => request.log.error({ err: { name: e.name } }, "could not record DENY"))
    }
    throw err
  }
  if (courseId) request.courseId = courseId
}

/**
 * What the Excel add-in's token may call: read its ONE course and write that
 * course's scores. Not "authenticated" routes (approving codes, revoking
 * links, the caller's profile), not system capabilities, not another course.
 * `courseId` is null before the route's course is resolved, and is then
 * checked again with the real one.
 */
export const EXCEL_TOKEN_CAPS: readonly Capability[] = ["course.view", "score.edit"]

export function excelTokenAllows(
  access: RouteAccess,
  excelCourseId: string,
  courseId: string | null,
): boolean {
  if (access === "public") return true
  if (access === "authenticated") return false
  if (!EXCEL_TOKEN_CAPS.includes(access.cap)) return false
  return courseId === null || courseId === excelCourseId
}

/** Who is calling, as the access hook read it from the live User row. Only valid on a non-public route. */
export const callerOf = (request: FastifyRequest) => ({
  userId: request.userId!,
  role: request.userRole!,
})

/** The course the access hook authorized this request against (course capabilities only). */
export const authorizedCourseId = (request: FastifyRequest) => request.courseId!

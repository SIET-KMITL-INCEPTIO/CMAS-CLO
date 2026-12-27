/**
 * Every route the server registers, with one valid request for each: the shared
 * base of the whole-system tests (#187–#190). The list comes from Fastify's
 * onRoute hook, and route-table.test.ts fails when a route has no sample here,
 * so a new route is covered by those tests the day it is added.
 */
import type { FastifyInstance, RouteOptions } from "fastify"
import { API_PREFIX, buildApp } from "../app.js"
import type { RouteAccess } from "../middlewares/access.middleware.js"

export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE"
export type TableRoute = {
  /** "PATCH /clos/:cloId": no prefix, no trailing slash. */
  key: string
  method: Method
  /** As registered, with the prefix. */
  url: string
  access: RouteAccess
}

/** The app, and the routes it registered (HEAD and the CORS preflight left out). */
export async function buildAppWithRoutes(): Promise<{
  app: FastifyInstance
  routes: TableRoute[]
}> {
  const seen: RouteOptions[] = []
  const app = await buildApp({ logger: false, onRoute: (r) => void seen.push(r) })
  const routes = seen
    .filter((r) => r.method !== "HEAD" && r.method !== "OPTIONS")
    .map((r) => ({
      key: `${String(r.method)} ${r.url.slice(API_PREFIX.length).replace(/\/$/, "")}`,
      method: r.method as Method,
      url: r.url,
      access: (r.config as { access: RouteAccess }).access,
    }))
  return { app, routes }
}

/** Account management is ADMIN's; an INSTRUCTOR may call everything else. */
export const needsAdmin = (r: TableRoute) =>
  typeof r.access === "object" && r.access.cap === "user.manage"

export const isWrite = (r: TableRoute) => ["POST", "PUT", "PATCH"].includes(r.method)

/** `userId` is someone other than the caller: nobody may remove themselves from a course. */
export type SampleIds = Record<
  | "courseId"
  | "cloId"
  | "objectiveId"
  | "activityId"
  | "studentId"
  | "uploadId"
  | "linkId"
  | "userId"
  // A preview saved with savePreview(), for the two import commits.
  | "previewToken",
  string
>

export type Sample = {
  /** A valid value for every query field the route reads. */
  query?: Record<string, string>
  /** A valid JSON body with every field the route takes. A POST, PUT or PATCH has this, `file` or `noBody`. */
  json?: Record<string, unknown>
  /** Fields of `json` that may be left out, as paths: "weight", "scores.0.reason". */
  optional?: string[]
  /** Fields of `json` that may be null. */
  nullable?: string[]
  /** Text fields of `json` that may be empty. */
  emptyOk?: string[]
  /** The body may be left out. */
  bodyOptional?: true
  /** Takes one .xlsx upload instead of JSON. */
  file?: "SCORE" | "ROSTER"
  /** A write that reads no body. */
  noBody?: true
  /** The handler itself makes no query (the access hook still may). */
  noDatabase?: true
  /** Never ends (Server-Sent Events): inject() would wait for it forever. */
  stream?: true
}

/** 32 bytes in base64url, the shape of every one-time token. */
const TOKEN_43 = "a".repeat(43)
const paging = { page: "1", perPage: "20" }
const confirm = { confirm: "true" }

const courseFields = {
  code: "TEST-SAMPLE",
  name: "รายวิชา",
  nameEn: "Course",
  semester: 1,
  year: 2569,
  section: "02",
  credits: 3,
  lectureHours: 3,
  practiceHours: 0,
  selfStudyHours: 6,
  // The one scale that takes a pass mark of its own.
  gradeScale: "PASS_FAIL",
  gradeMethod: "CRITERION_REFERENCED",
  passCriteria: 50,
  cloPassMark: 60,
  classTarget: 80,
}
const cloFields = {
  number: 2,
  description: "อธิบายได้",
  weight: 0,
  bloomLevel: "APPLY",
  levelSource: "MANUAL",
  soloLevel: "DEEP",
}
const objectiveFields = { number: 2, description: "ทำได้", weight: 50 }
const activityFields = {
  name: "สอบย่อย",
  type: "CUSTOM",
  typeLabel: "ค่าย",
  assessmentMethod: "CUSTOM",
  assessmentLabel: "สังเกต",
  criteriaNote: "หมายเหตุ",
  maxScore: 10,
  passScore: 5,
  weight: 0,
  order: 1,
}

export const samples = (ids: SampleIds): Record<string, Sample> => ({
  "GET /health": { noDatabase: true },

  "POST /auth/google": { json: { idToken: "x" } },
  "POST /auth/email-link": { json: { email: "someone@cmas.test" } },
  "POST /auth/email-link/verify": { json: { token: TOKEN_43 } },
  "POST /auth/refresh": { noBody: true }, // reads the cookie
  "POST /auth/logout": { noBody: true },
  "GET /auth/me": {},
  "PATCH /auth/me": { json: { name: "ชื่อใหม่" } },

  "GET /users": { query: { status: "ACTIVE" } },
  "POST /users": { json: { email: "new@cmas.test", name: "ผู้ใช้", role: "INSTRUCTOR" } },
  "PATCH /users/:id/approve": { noBody: true },
  "GET /users/instructors": { query: { q: "a", limit: "8" } },
  "GET /users/:userId": {},
  "PATCH /users/:userId": {
    json: { name: "ชื่อใหม่", role: "INSTRUCTOR" },
    optional: ["name", "role"],
  },
  "PATCH /users/:userId/status": { json: { isActive: true } },
  "GET /users/:userId/auth-events": { query: { action: "LOGIN", ...paging } },

  "GET /courses": {
    query: { year: "2569", semester: "1", q: "a", sort: "code:asc", ...paging },
  },
  "POST /courses": {
    json: { ...courseFields, instructors: [{ userId: ids.userId }] },
    // All but these four have a default, and a course may start with no co-teacher.
    optional: [
      ...Object.keys(courseFields).filter((k) => !["code", "name", "semester", "year"].includes(k)),
      "instructors",
      "instructors.0",
    ],
    nullable: ["nameEn"],
    emptyOk: ["nameEn"],
  },
  "GET /courses/:courseId": {},
  "PATCH /courses/:courseId": {
    json: { ...courseFields, code: "TEST-PATCHED" },
    optional: Object.keys(courseFields),
    nullable: ["nameEn"],
    emptyOk: ["nameEn"],
  },
  "DELETE /courses/:courseId": { query: confirm },
  "GET /courses/:courseId/impact": {},
  "GET /courses/:courseId/instructors": {},
  "POST /courses/:courseId/instructors": { json: { userId: ids.userId } },
  "DELETE /courses/:courseId/instructors/:userId": {},
  "POST /courses/copy-level/preview": { json: { level: 1, fromYear: 2569, toYear: 2570 } },
  "POST /courses/copy-level/commit": {
    json: { level: 1, fromYear: 2569, toYear: 2570, courseIds: [ids.courseId] },
  },
  "POST /courses/:courseId/duplicate": { noBody: true },

  "GET /courses/:courseId/clos": {},
  "POST /courses/:courseId/clos": {
    json: cloFields,
    // Without a source it is AUTO, which refuses the soloLevel beside it.
    optional: ["weight"],
    nullable: ["weight"],
  },
  "PATCH /courses/:courseId/clos/reorder": { json: { order: [ids.cloId] } },
  "PATCH /clos/:cloId": {
    json: { ...cloFields, number: 3 },
    optional: Object.keys(cloFields),
    nullable: ["weight"],
  },
  "DELETE /clos/:cloId": { query: confirm },
  "GET /clos/:cloId/objectives": {},
  "POST /clos/:cloId/objectives": {
    json: objectiveFields,
    optional: ["weight"],
    nullable: ["weight"],
  },
  "PATCH /objectives/:objectiveId": {
    json: { ...objectiveFields, number: 3 },
    optional: Object.keys(objectiveFields),
    nullable: ["weight"],
  },
  "DELETE /objectives/:objectiveId": { query: confirm },

  "GET /courses/:courseId/activities": {},
  "POST /courses/:courseId/activities": {
    json: activityFields,
    optional: ["assessmentMethod", "criteriaNote", "passScore", "weight", "order"],
    emptyOk: ["criteriaNote"],
  },
  "PATCH /courses/:courseId/activities/reorder": { json: { order: [ids.activityId] } },
  "PATCH /activities/:activityId": {
    json: activityFields,
    optional: Object.keys(activityFields),
    emptyOk: ["criteriaNote"],
  },
  "DELETE /activities/:activityId": { query: confirm },
  "GET /courses/:courseId/criteria": {},
  "PUT /courses/:courseId/criteria": {
    json: {
      cells: [{ activityId: ids.activityId, objectiveId: ids.objectiveId, weight: 100 }],
    },
    optional: ["cells.0"], // an empty list clears the table
  },
  "POST /activities/:activityId/duplicate": { noBody: true },
  "PUT /courses/:courseId/group-weights": {
    json: { mode: "GROUP", weights: { TEST: 100 } },
    optional: ["weights.TEST"], // the keys are the caller's own
  },
  "POST /activities/:activityId/close": {
    json: { blank: "EXCUSED", reason: "ลาป่วย" },
    optional: ["blank"],
    bodyOptional: true,
  },
  "POST /activities/:activityId/reopen": { noBody: true },

  "GET /courses/:courseId/students": {
    query: { q: "a", status: "ALL", sort: "studentCode:asc", ...paging },
  },
  "POST /courses/:courseId/students": { json: { studentCode: "SAMPLE", name: "นักศึกษา" } },
  "PATCH /students/:studentId": { json: { name: "นักศึกษา" } },
  "DELETE /students/:studentId": { query: confirm },
  "GET /courses/:courseId/students/template": {},
  "GET /courses/:courseId/students/export": {},
  "POST /courses/:courseId/students/import/preview": { file: "ROSTER" },
  "POST /courses/:courseId/students/import/commit": { json: { previewToken: ids.previewToken } },
  "POST /students/:studentId/withdraw": { noBody: true },
  "POST /students/:studentId/restore": { noBody: true },
  "PUT /students/:studentId/remediation-plans/:cloId": { json: { plan: "ทบทวนบทที่ 1" } },
  "DELETE /students/:studentId/remediation-plans/:cloId": {},

  "GET /courses/:courseId/scores": { query: { status: "ALL", ...paging } },
  "PUT /courses/:courseId/scores": {
    json: {
      scores: [
        {
          studentId: ids.studentId,
          activityId: ids.activityId,
          score: "EXCUSED",
          reason: "ลาป่วย",
          from: null,
        },
      ],
      source: "MANUAL",
    },
    optional: ["source", "scores.0.reason"],
    nullable: ["scores.0.score", "scores.0.from"],
  },
  "GET /courses/:courseId/scores/template": {},
  "POST /courses/:courseId/scores/import/preview": { file: "SCORE" },
  "POST /courses/:courseId/scores/import/commit": { json: { previewToken: ids.previewToken } },
  "GET /courses/:courseId/uploads": { query: { kind: "SCORES", ...paging } },
  "GET /uploads/:uploadId/errors": { query: { format: "json" } },
  "GET /courses/:courseId/score-changes": {
    query: { studentId: ids.studentId, activityId: ids.activityId, ...paging },
  },

  "GET /courses/:courseId/grading": {},
  "PUT /courses/:courseId/grade-bands": {
    json: {
      gradeScale: "PASS_FAIL",
      gradeMethod: "CRITERION_REFERENCED",
      passCriteria: 50,
      bands: [
        { grade: "S", minValue: 50 },
        { grade: "U", minValue: 0 },
      ],
    },
    // Which grades a scale needs is a rule of its own (422), not the body's shape.
    optional: ["gradeScale", "gradeMethod", "passCriteria", "bands.0", "bands.1"],
  },
  "POST /courses/:courseId/grading/run": { noBody: true },
  "DELETE /courses/:courseId/grading": { query: confirm },
  "PUT /students/:studentId/grade-override": { json: { grade: "A", reason: "แก้คะแนน" } },
  "DELETE /students/:studentId/grade-override": {},

  "GET /dashboard/overview": {},
  "GET /courses/:courseId/dashboard/attainment": {},
  "GET /courses/:courseId/dashboard/at-risk": {},
  "GET /courses/:courseId/dashboard/summary": {},
  "GET /courses/:courseId/dashboard/students": {},
  "GET /courses/:courseId/dashboard/students/:studentId": {},
  "GET /courses/:courseId/dashboard/export": {
    query: { scope: "student", studentId: ids.studentId, format: "xlsx" },
  },
  "GET /courses/:courseId/grades/export": {},
  "GET /courses/:courseId/scores/export": { query: { type: "both" } },

  "GET /events": { stream: true, noDatabase: true },

  "POST /excel/device": { noBody: true },
  "POST /excel/token": { json: { deviceCode: TOKEN_43 } },
  "GET /excel/addin": { noDatabase: true },
  "GET /excel/addin/file": { noDatabase: true },
  "POST /courses/:courseId/excel-links": { json: { userCode: "ABCD-2345" } },
  "GET /courses/:courseId/excel-workbook": {},
  "GET /courses/:courseId/revision": {},
  "GET /excel/links": {},
  "DELETE /excel/links/:linkId": {},
})

/** The route's address with real ids and, when the sample has one, its query. */
export function urlOf(route: TableRoute, sample: Sample, ids: SampleIds): string {
  const path = route.url.replace(/:(\w+)/g, (_, name: string) => {
    const id = name === "id" ? ids.userId : ids[name as keyof SampleIds]
    if (!id) throw new Error(`${route.key}: no sample id for :${name}`)
    return id
  })
  return sample.query ? `${path}?${new URLSearchParams(sample.query).toString()}` : path
}

/** One "file" part, as the web app uploads it (S-6). */
export function multipart(file: Buffer, fileName = "sample.xlsx") {
  const boundary = "cmas-test-boundary"
  return {
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\n` +
          "Content-Type: application/octet-stream\r\n\r\n",
      ),
      file,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  }
}

/** A different address per request, so the per-IP limits never answer for the route. */
export function newAddress() {
  let n = 0
  return () => `10.60.${Math.floor(++n / 250)}.${(n % 250) + 1}`
}

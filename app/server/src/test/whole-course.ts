/**
 * For the whole-system tests that need rows (#187, #188): one course with a row
 * of every kind the routes take an id of, and a fingerprint of the whole
 * database to show that a refused request wrote nothing.
 */
import * as XLSX from "xlsx"
import type { InjectOptions } from "fastify"
import { prisma } from "../db/prisma.js"
import { env } from "../lib/env.js"
import { signRefreshToken } from "../lib/jwt.js"
import { savePreview } from "../lib/preview-store.js"
import { NAME_HEADER, STUDENT_CODE_HEADER } from "../lib/excel.js"
import { courseBody, setupFixture, type Fixture } from "./db-fixture.js"
import {
  buildAppWithRoutes,
  multipart,
  needsAdmin,
  newAddress,
  samples,
  urlOf,
  type Sample,
  type SampleIds,
  type TableRoute,
} from "./route-table.js"

export type WholeCourse = {
  routes: TableRoute[]
  ids: SampleIds
  sampleOf: (route: TableRoute) => Sample
  /** The route's own sample, signed in as who may call it, with `change` on top. */
  call: (route: TableRoute, change?: InjectOptions) => ReturnType<Fixture["call"]>
  close: () => Promise<void>
}

export async function setupWholeCourse(code: string): Promise<WholeCourse> {
  const f = await setupFixture()
  const { app, routes } = await buildAppWithRoutes()
  await app.close() // only its route list is wanted
  const teacher = f.users.teacherA

  const make = async (url: string, payload: object) => {
    const res = await f.call("teacherA", { method: "POST", url: `/api/v1${url}`, payload })
    if (res.statusCode !== 201) throw new Error(`POST ${url}: ${res.statusCode} ${res.body}`)
    return res.json<{ data: { id: string } }>().data.id
  }
  const courseId = await make("/courses", courseBody(code))
  const cloId = await make(`/courses/${courseId}/clos`, {
    number: 1,
    description: "c",
    bloomLevel: "APPLY",
  })
  const objectiveId = await make(`/clos/${cloId}/objectives`, {
    number: 1,
    description: "o",
    weight: 50,
  })
  const activityId = await make(`/courses/${courseId}/activities`, {
    name: "a",
    type: "TEST",
    maxScore: 10,
    weight: 100,
  })
  const studentId = await make(`/courses/${courseId}/students`, { studentCode: "S1", name: "s" })
  const upload = await prisma.scoreUploadLog.create({
    data: { courseId, uploadedBy: teacher.id, fileName: "x.xlsx", recordsOk: 0, recordsFail: 0 },
  })
  const link = await prisma.excelLink.create({
    data: {
      userId: teacher.id,
      courseId,
      tokenHash: `test-${courseId}`,
      expiresAt: new Date(Date.now() + 3_600_000),
    },
  })
  const ids: SampleIds = {
    courseId,
    cloId,
    objectiveId,
    activityId,
    studentId,
    uploadId: upload.id,
    linkId: link.id,
    userId: f.users.teacherB.id,
    previewToken: "",
  }

  const sampleOf = (route: TableRoute) => {
    const kind = route.key.includes("/scores/import") ? "SCORE" : "ROSTER"
    const preview = {
      fileName: "x.xlsx",
      okRows: 0,
      failedRows: 0,
      rejects: [],
      cells: [],
      add: [],
    }
    const previewToken = savePreview(kind, courseId, teacher.id, preview)
    return samples({ ...ids, previewToken })[route.key]!
  }
  const address = newAddress()
  const refresh = await signRefreshToken({ sub: teacher.id, role: "INSTRUCTOR" })

  return {
    routes,
    ids,
    sampleOf,
    call: (route, change = {}) => {
      const sample = sampleOf(route)
      const body = sample.file ? multipart(workbook()) : sample.json ? { payload: sample.json } : {}
      return f.call(needsAdmin(route) ? "admin" : "teacherA", {
        method: route.method,
        url: urlOf(route, sample, ids),
        remoteAddress: address(),
        ...body,
        ...change,
        headers: {
          origin: env.CORS_ORIGIN,
          cookie: `cmas_rt=${refresh}`,
          ...("headers" in body ? body.headers : {}),
          ...change.headers,
        },
      })
    },
    close: f.close,
  }
}

function workbook() {
  const book = XLSX.utils.book_new()
  const rows = [
    [STUDENT_CODE_HEADER, NAME_HEADER],
    ["1", "ก"],
  ]
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows))
  return XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer
}

/** One hash per table, over every row. Two equal ones mean nothing was written. */
export async function fingerprint(): Promise<Record<string, string>> {
  const tables = await prisma.$queryRaw<{ name: string }[]>`
    SELECT table_name AS name FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1`
  const each = tables.map(
    // The names come from the database's own catalogue, never from a request.
    ({ name }) =>
      `SELECT '${name}' AS name, md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS hash FROM "${name}" t`,
  )
  const rows = await prisma.$queryRawUnsafe<{ name: string; hash: string }[]>(
    each.join(" UNION ALL "),
  )
  return Object.fromEntries(rows.map((r) => [r.name, r.hash]))
}

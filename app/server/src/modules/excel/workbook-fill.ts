/**
 * Writes a course's roster and latest scores into the score workbook template,
 * so a download can be read before (or without) connecting: with macros
 * blocked, the instructor still sees the scores.
 *
 * Two sheets are written, exactly where modCmasSync.bas draws and reads them:
 * the visible form, and the very hidden "_cmas" sheet with the ids and the base
 * values. On the first connect the VBA attaches to them, sends what was typed
 * offline, then draws the sheet afresh (B3, the fingerprint, is left empty).
 *
 * Only the cells, the column widths and the used range change. Styles come from
 * the template: scripts/build-excel-template.mjs lets the VBA draw a small sample
 * course and keeps the empty, styled cells, which STYLE_AT names. Every other
 * part of the file, the VBA project included, is copied byte for byte.
 */
import * as XLSX from "xlsx"
import { thaiDateTime } from "../../lib/thai-time.js"
import type { ScoreService } from "../scores/scores.service.js"
import { escapeXml } from "./workbook-stamp.js"

const CFB = XLSX.CFB
export const SCORE_SHEET_PART = "xl/worksheets/sheet1.xml"
export const BASE_SHEET_PART = "xl/worksheets/sheet2.xml"

/** The coordinates in modCmasSync.bas (compared by workbook-fill.test.ts). */
export const VBA_LAYOUT = {
  SHEET_BASE: "_cmas",
  LAYOUT: "form-6",
  ROW_TITLE: 1,
  ROW_INFO: 2,
  ROW_TEACH: 3,
  ROW_HEAD: 4,
  ROW_MAX: 5,
  FIRST_ROW: 6,
  COL_CODE: 1,
  COL_NAME: 2,
  FIRST_COL: 3,
  COL_FORM: 1,
  COL_CREDITS: 4,
  COL_TERM: 7,
  COL_TEACHERS: 7,
  COL_STATUS: 4,
} as const
const L = VBA_LAYOUT

/** The wording in app/excel-addin/text/th.json (compared by workbook-fill.test.ts). */
export const TEXT = {
  hdrCode: "รหัสนักศึกษา",
  hdrName: "ชื่อ-นามสกุล",
  hdrActivity: "กิจกรรมที่ {0}",
  hdrMaxRow: "คะแนนเต็ม",
  hdrTotal: "คะแนนรวม",
  formTitle: "แบบฟอร์มบันทึกคะแนน",
  formTerm: "ภาคเรียนที่ {0} ปีการศึกษา {1}",
  formCredits: "หน่วยกิต {0}",
  formTeachers: "ผู้สอน {0}",
  formCode: "รหัสวิชา {0}",
  formName: "ชื่อวิชา {0}",
} as const
const t = (key: keyof typeof TEXT, a0: string | number = "", a1: string | number = "") =>
  TEXT[key].replace("{0}", () => String(a0)).replace("{1}", () => String(a1))

/** Where the template's sample course wears each style: C open, D closed, E the total. */
const STYLE_AT = {
  title: "A1",
  status: "D1",
  form: "A2",
  head: "C4",
  max: "C5",
  maxLabel: "B5",
  code: "A6",
  name: "B6",
  open: "C6",
  locked: "D6",
  total: "E6",
} as const
type Style = keyof typeof STYLE_AT

export type WorkbookGrid = Pick<
  Awaited<ReturnType<ScoreService["grid"]>>["data"],
  "course" | "activities" | "students"
>
type Value = string | number | null

const colName = (c: number) => XLSX.utils.encode_col(c - 1)
// "_x0041_" in a cell's text means the character U+0041, so a literal "_x" is escaped (ECMA-376 22.9.2.19).
const cellText = (s: string) => escapeXml(s.replace(/_(?=x[0-9A-Fa-f]{4}_)/g, "_x005F_"))

/** One cell. Text is an inline string, so a name starting with "=" is never a formula. */
function cell(row: number, col: number, value: Value, style?: string, formula?: string): string {
  const open = `<c r="${colName(col)}${row}"${style ? ` s="${style}"` : ""}`
  if (formula) return `${open}><f>${formula}</f><v>${value ?? 0}</v></c>`
  if (value === null) return style ? `${open}/>` : ""
  if (typeof value === "number") return `${open}><v>${value}</v></c>`
  return `${open} t="inlineStr"><is><t xml:space="preserve">${cellText(value)}</t></is></c>`
}

const row = (n: number, cells: string[], attrs = "") =>
  `<row r="${n}"${attrs}>${cells.join("")}</row>`
const height = (points: number) => ` ht="${points}" customHeight="1"`

/** What a score cell holds: a number, "x" for excused, or nothing (modCmasSync ToCell). */
const toCell = (v: number | "EXCUSED" | null | undefined): Value =>
  v === "EXCUSED" ? "x" : (v ?? null)
const sum = (values: Value[]) =>
  values.reduce<number>((n, v) => n + (typeof v === "number" ? v : 0), 0)

function scoreRows(grid: WorkbookGrid, style: Record<Style, string>, now: Date): string {
  const { course, activities, students } = grid
  const total = L.FIRST_COL + activities.length
  const sumOf = (r: number) =>
    activities.length ? `SUM(${colName(L.FIRST_COL)}${r}:${colName(total - 1)}${r})` : undefined
  const term = `${t("formTerm", course.semester, course.year)} Sec ${course.section}`
  const courseName = course.nameEn ? `${course.name} (${course.nameEn})` : course.name
  const maxScores = activities.map((a) => a.maxScore)
  const status = `คะแนน ณ ${thaiDateTime(now)} ยังไม่ได้เชื่อมต่อกับ CMAS`

  return [
    row(
      L.ROW_TITLE,
      [
        cell(L.ROW_TITLE, L.COL_FORM, t("formTitle"), style.title),
        cell(L.ROW_TITLE, L.COL_STATUS, status, style.status),
      ],
      height(21.75),
    ),
    row(
      L.ROW_INFO,
      [
        cell(L.ROW_INFO, L.COL_FORM, t("formCode", course.code), style.form),
        cell(L.ROW_INFO, L.COL_CREDITS, t("formCredits", course.credits), style.form),
        cell(L.ROW_INFO, L.COL_TERM, term, style.form),
      ],
      height(18),
    ),
    row(
      L.ROW_TEACH,
      [
        cell(L.ROW_TEACH, L.COL_FORM, t("formName", courseName), style.form),
        cell(
          L.ROW_TEACH,
          L.COL_TEACHERS,
          t("formTeachers", course.instructors.join(", ")),
          style.form,
        ),
      ],
      height(22),
    ),
    // No height: Excel fits the row to the longest activity name when it opens the file.
    row(L.ROW_HEAD, [
      cell(L.ROW_HEAD, L.COL_CODE, t("hdrCode"), style.head),
      cell(L.ROW_HEAD, L.COL_NAME, t("hdrName"), style.head),
      ...activities.map((a, j) =>
        cell(L.ROW_HEAD, L.FIRST_COL + j, `${t("hdrActivity", j + 1)}\n${a.name}`, style.head),
      ),
      cell(L.ROW_HEAD, total, t("hdrTotal"), style.head),
    ]),
    row(L.ROW_MAX, [
      cell(L.ROW_MAX, L.COL_CODE, null, style.max),
      cell(L.ROW_MAX, L.COL_NAME, t("hdrMaxRow"), style.maxLabel),
      ...maxScores.map((max, j) => cell(L.ROW_MAX, L.FIRST_COL + j, max, style.max)),
      cell(
        L.ROW_MAX,
        total,
        activities.length ? sum(maxScores) : null,
        style.max,
        sumOf(L.ROW_MAX),
      ),
    ]),
    ...students.map((s, i) => {
      const r = L.FIRST_ROW + i
      const values = activities.map((a) => toCell(s.scores[a.id]))
      return row(r, [
        cell(r, L.COL_CODE, s.studentCode, style.code),
        cell(r, L.COL_NAME, s.name, style.name),
        ...activities.map((a, j) =>
          cell(
            r,
            L.FIRST_COL + j,
            values[j]!,
            a.closedAt || s.status === "WITHDRAWN" ? style.locked : style.open,
          ),
        ),
        cell(r, total, activities.length ? sum(values) : null, style.total, sumOf(r)),
      ])
    }),
  ].join("")
}

/** The "_cmas" sheet as AttachBook and RebuildMaps in modCmasSync.bas read it. */
function baseRows(courseId: string, sheetName: string, { activities, students }: WorkbookGrid) {
  const across = (r: number, value: (a: WorkbookGrid["activities"][number]) => Value) =>
    activities.map((a, j) => cell(r, L.FIRST_COL + j, value(a)))
  const label = (r: number, name: string, value: Value) => [cell(r, 1, name), cell(r, 2, value)]
  return [
    row(1, [...label(1, "courseId", courseId), ...across(1, (a) => a.maxScore)]),
    row(2, [...label(2, "sheet", sheetName), ...across(2, (a) => (a.closedAt ? 1 : 0))]),
    row(3, label(3, "shape", null)),
    row(L.ROW_HEAD, [...label(4, "layout", L.LAYOUT), ...across(L.ROW_HEAD, (a) => a.id)]),
    ...students.map((s, i) => {
      const r = L.FIRST_ROW + i
      return row(r, [
        cell(r, 1, s.id),
        cell(r, 2, s.status === "WITHDRAWN" ? 1 : 0),
        ...across(r, (a) => toCell(s.scores[a.id])),
      ])
    }),
  ].join("")
}

function withRows(xml: string, rows: string, lastCell: string): string {
  const data = /<sheetData\/>|<sheetData>.*<\/sheetData>/s
  if (!data.test(xml)) throw new Error("the template sheet has no sheetData")
  return xml
    .replace(data, () => `<sheetData>${rows}</sheetData>`)
    .replace(/<dimension ref="[^"]*"\/>/, `<dimension ref="A1:${lastCell}"/>`)
}

/** The sample's widths (code, name, C an activity, E the total) spread over this course's columns. */
function withWidths(xml: string, activities: number): string {
  const widths = [...xml.matchAll(/<col min="(\d+)" max="(\d+)" ([^>]*)\/>/g)]
  const of = (col: number) => {
    const found = widths.find((m) => Number(m[1]) <= col && col <= Number(m[2]))
    if (!found) throw new Error(`the template has no width for column ${col}`)
    return found[3]
  }
  const total = L.FIRST_COL + activities
  const col = (min: number, max: number, sample: number) =>
    min > max ? "" : `<col min="${min}" max="${max}" ${of(sample)}/>`
  const cols = col(1, 1, 1) + col(2, 2, 2) + col(L.FIRST_COL, total - 1, 3) + col(total, total, 5)
  return xml.replace(/<cols>.*<\/cols>/s, `<cols>${cols}</cols>`)
}

function stylesOf(xml: string): Record<Style, string> {
  const at = (ref: string) => {
    const style = new RegExp(`<c r="${ref}" s="(\\d+)"`).exec(xml)?.[1]
    if (!style) throw new Error(`the template has no style at ${ref}`)
    return style
  }
  return Object.fromEntries(
    Object.entries(STYLE_AT).map(([name, ref]) => [name, at(ref)]),
  ) as Record<Style, string>
}

/** The name of the visible sheet, which "_cmas" records. Also proves the parts are in that order. */
function visibleSheetName(workbookXml: string): string {
  const names = [...workbookXml.matchAll(/<sheet name="([^"]*)"/g)].map((m) => m[1]!)
  if (names.length !== 2 || names[1] !== L.SHEET_BASE)
    throw new Error(`the template must hold a score sheet, then ${L.SHEET_BASE}`)
  return names[0]!
}

/** A copy of `template` holding this course's roster and scores as they are in `grid`. */
export function fillWorkbook(
  template: Buffer,
  courseId: string,
  grid: WorkbookGrid,
  now = new Date(),
): Buffer {
  const zip = CFB.read(template, { type: "buffer" })
  const part = (path: string) => {
    const entry = CFB.find(zip, `/${path}`)
    if (!entry) throw new Error(`the template has no ${path}`)
    return entry
  }
  const read = (path: string) => Buffer.from(part(path).content as Uint8Array).toString("utf8")
  const write = (path: string, xml: string) => {
    const content = Buffer.from(xml, "utf8")
    Object.assign(part(path), { content, size: content.length })
  }

  const sheetName = visibleSheetName(read("xl/workbook.xml"))
  const sheet = read(SCORE_SHEET_PART)
  const { activities, students } = grid
  const lastRow = L.FIRST_ROW - 1 + students.length
  const total = L.FIRST_COL + activities.length

  write(
    SCORE_SHEET_PART,
    withWidths(
      withRows(
        sheet,
        scoreRows(grid, stylesOf(sheet), now),
        `${colName(Math.max(total, L.COL_TERM))}${lastRow}`,
      ),
      activities.length,
    ),
  )
  write(
    BASE_SHEET_PART,
    withRows(
      read(BASE_SHEET_PART),
      baseRows(courseId, sheetName, grid),
      `${colName(total - 1)}${lastRow}`,
    ),
  )
  // Not compressed: stampWorkbook writes the file again right after, and compresses it once.
  return Buffer.from(CFB.write(zip, { fileType: "zip", type: "buffer", compression: false }))
}

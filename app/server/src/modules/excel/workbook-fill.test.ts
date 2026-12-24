/** #179: the released template, filled. Excel itself is checked by hand (app/excel-addin/README.md). */
import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { partNames, partOf, readFilled } from "../../test/read-filled.js"
import { fakeXlsm } from "../../test/fake-xlsm.js"
import { WORKBOOK_TEMPLATE } from "./addin-release.js"
import {
  BASE_SHEET_PART,
  fillWorkbook,
  SCORE_SHEET_PART,
  TEXT,
  VBA_LAYOUT,
  type WorkbookGrid,
} from "./workbook-fill.js"

const addin = (path: string) => new URL(`../../../../excel-addin/${path}`, import.meta.url)
const template = readFileSync(WORKBOOK_TEMPLATE)
const now = new Date("2026-12-24T03:05:00Z")

const activity = (id: string, name: string, maxScore: number, closedAt: Date | null = null) => ({
  id,
  name,
  maxScore,
  passScore: 0,
  closedAt,
})
const grid: WorkbookGrid = {
  course: {
    code: "CS101",
    name: "วิชา",
    nameEn: "Course",
    section: "01",
    semester: 1,
    year: 2569,
    credits: "3 (2-2-5)",
    instructors: ["ก", "ข"],
  },
  activities: [activity("a1", "Quiz", 10), activity("a2", "Lab $& <1>", 20.5, now)],
  students: [
    {
      id: "s1",
      studentCode: "001",
      name: '=HYPERLINK("x")',
      status: "ENROLLED",
      scores: { a1: 7.5, a2: "EXCUSED" },
    },
    { id: "s2", studentCode: "002", name: "ข & _x0041_", status: "WITHDRAWN", scores: { a1: 0 } },
  ],
}
const filled = fillWorkbook(template, "c1", grid, now)

describe("the coordinates and words shared with the VBA", () => {
  const vba = readFileSync(addin("src/modCmasSync.bas"), "ascii")

  it.each(Object.entries(VBA_LAYOUT))("%s is %s in modCmasSync.bas too", (name, value) => {
    const found = new RegExp(`^Private Const ${name} As \\w+ = "?([^"\\r\\n]+?)"?\\r?$`, "m").exec(
      vba,
    )
    expect(found?.[1]).toBe(String(value))
  })

  it("uses the add-in's own wording", () => {
    const words = JSON.parse(readFileSync(addin("text/th.json"), "utf8")) as Record<string, string>
    for (const [key, value] of Object.entries(TEXT)) expect(words[key]).toBe(value)
  })
})

describe("the visible form", () => {
  const { form, formSheet } = readFilled(filled)

  it("says whose scores they are, when they were read, and that nothing is connected", () => {
    expect(form["A2"]).toBe("รหัสวิชา CS101")
    expect(form["A3"]).toBe("ชื่อวิชา วิชา (Course)")
    expect(form["G2"]).toBe("ภาคเรียนที่ 1 ปีการศึกษา 2569 Sec 01")
    expect(form["G3"]).toBe("ผู้สอน ก, ข")
    expect(form["D1"]).toBe("คะแนน ณ 2026-12-24 10:05 ยังไม่ได้เชื่อมต่อกับ CMAS")
  })

  it("names each activity once, under its number (#178)", () => {
    expect(form["C4"]).toBe("กิจกรรมที่ 1\nQuiz")
    expect(form["D4"]).toBe("กิจกรรมที่ 2\nLab $& <1>")
    expect([form["C5"], form["D5"], form["E5"]]).toEqual([10, 20.5, 30.5])
  })

  it("holds the scores, with text never read as a formula or an escape", () => {
    expect([form["A6"], form["C6"], form["D6"], form["E6"]]).toEqual(["001", 7.5, "x", 7.5])
    expect(form["B6"]).toBe('=HYPERLINK("x")')
    expect((formSheet["B6"] as { f?: string }).f).toBeUndefined()
    expect((formSheet["E6"] as { f?: string }).f).toBe("SUM(C6:D6)")
    expect(partOf(filled, SCORE_SHEET_PART).toString()).toContain("&#38; _x005F_x0041_")
  })

  it("greys a closed activity and a withdrawn student, and leaves only the rest editable", () => {
    const xml = partOf(filled, SCORE_SHEET_PART).toString()
    const styleOf = (ref: string) => new RegExp(`<c r="${ref}" s="(\\d+)"`).exec(xml)![1]
    expect(styleOf("D6")).toBe(styleOf("C7"))
    expect(styleOf("C6")).not.toBe(styleOf("D6"))
    expect(xml).toContain("<sheetProtection ")
    const xfs = /<cellXfs.*?<\/cellXfs>/s.exec(partOf(filled, "xl/styles.xml").toString())![0]
    const formats = xfs.match(/<xf .*?(?:<\/xf>|\/>(?=<xf |<\/cellXfs))/gs)!
    expect(formats[Number(styleOf("C6"))]).toContain('locked="0"')
    expect(formats[Number(styleOf("D6"))]).not.toContain('locked="0"')
  })
})

describe('the hidden "_cmas" sheet, as AttachBook and RebuildMaps read it', () => {
  const { names, base } = readFilled(filled)

  it("records the course, the sheet, the layout, and no fingerprint", () => {
    expect(base).toMatchObject({ B1: "c1", B2: names[0], B4: "form-6" })
    expect(base["B3"]).toBeUndefined()
    expect(partOf(filled, "xl/workbook.xml").toString()).toMatch(/name="_cmas"[^>]*veryHidden/)
  })

  it("holds full marks, closed flags, ids and the base value of every cell", () => {
    expect([base["C1"], base["D1"]]).toEqual([10, 20.5])
    expect([base["C2"], base["D2"]]).toEqual([0, 1])
    expect([base["C4"], base["D4"], base["E4"]]).toEqual(["a1", "a2", undefined])
    expect([base["A6"], base["B6"], base["C6"], base["D6"]]).toEqual(["s1", 0, 7.5, "x"])
    expect([base["A7"], base["B7"], base["C7"], base["D7"]]).toEqual(["s2", 1, 0, undefined])
    expect(base["A8"]).toBeUndefined()
  })
})

describe("the file", () => {
  it("changes the two sheets and copies every other part byte for byte, the VBA included", () => {
    expect(partNames(filled)).toEqual(partNames(template))
    const changed = partNames(template)
      .map((p: string) => p.replace(/^Root Entry\//, ""))
      .filter((p: string) => !p.includes("Sh33tJ5"))
      .filter((p: string) => !partOf(filled, p).equals(partOf(template, p)))
    expect(changed.sort()).toEqual([SCORE_SHEET_PART, BASE_SHEET_PART])
  })

  it.each([
    ["no activities", { ...grid, activities: [] }],
    ["no students", { ...grid, students: [] }],
    ["neither", { ...grid, activities: [], students: [] }],
  ])("is readable with %s", (_name, some) => {
    const { form, base } = readFilled(fillWorkbook(template, "c1", some, now))
    expect(form["A1"]).toBe("แบบฟอร์มบันทึกคะแนน")
    expect(base["B1"]).toBe("c1")
  })

  it("gives every activity column the same width, and the total its own", () => {
    const wide = Array.from({ length: 30 }, (_, i) => activity(`a${i}`, `Q${i}`, 1))
    const xml = partOf(
      fillWorkbook(template, "c1", { ...grid, activities: wide }, now),
      SCORE_SHEET_PART,
    ).toString()
    expect(xml).toMatch(/<col min="3" max="32" [^>]*\/><col min="33" max="33" [^>]*\/><\/cols>/)
    expect(xml).toContain("SUM(C6:AF6)")
  })

  it("refuses a template without the two sheets", () => {
    expect(() => fillWorkbook(fakeXlsm(), "c1", grid)).toThrow(/xl\/workbook\.xml/)
  })
})

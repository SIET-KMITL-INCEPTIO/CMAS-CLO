import * as XLSX from "xlsx"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  activityHeader,
  asText,
  buildWorkbook,
  ExcelFileError,
  fileStamp,
  isXlsx,
  MAX_ROWS,
  readTable,
  safeText,
  STUDENT_CODE_HEADER as CODE,
} from "./excel.js"

const widths = (head: string[], rows: (string | number | null)[][]) => {
  const buf = buildWorkbook([{ name: "s", title: "t", info: [["Sec", "01"]], head, rows }])
  const wb = XLSX.read(buf, { type: "buffer", cellStyles: true })
  return wb.Sheets["s"]!["!cols"]!.map((c) => Math.round(c.wch!))
}

describe("buildWorkbook column widths", () => {
  it("fits the longest text of every column, not only the second", () => {
    expect(widths(["CLO", "รหัส", "ชื่อ"], [["CLO 1", "001", "x".repeat(40)]])).toEqual([
      12, 12, 42,
    ])
  })

  it("does not count Thai marks, and stops at 80", () => {
    expect(widths(["a", "b"], [["ที่".repeat(20), "y".repeat(200)]])).toEqual([22, 80])
  })

  it("leaves the id of an activity header out of the width", () => {
    expect(widths(["รหัส", `Quiz 1 (เต็ม 20) [${"k".repeat(36)}]`], [])).toEqual([12, 17])
  })
})

describe("fileStamp", () => {
  afterEach(() => void vi.useRealTimers())

  it("names the file by Thai time", () => {
    vi.useFakeTimers().setSystemTime(new Date("2026-12-31T17:30:00Z"))
    expect(fileStamp()).toBe("202701010030")
  })
})

/** An .xlsx whose sheets hold the given rows. */
function book(...sheets: unknown[][][]): Buffer {
  const wb = XLSX.utils.book_new()
  sheets.forEach((rows, i) =>
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), `s${i}`),
  )
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer
}
const filler = (n: number) => Array.from({ length: n }, (_, i) => [`line ${i}`])

describe("readTable", () => {
  it("drops a NUL from a cell: the database refuses it", () => {
    const table = readTable(
      book([
        [CODE, "ชื่อ\0"],
        ["1\0", "ก\0ข"],
      ]),
    )
    expect(table.headers).toEqual([CODE, "ชื่อ"])
    expect(table.rows[0]!.cells).toEqual(["1", "กข"])
  })

  it("finds the table under the faculty's header block and keeps Excel's row numbers", () => {
    const table = readTable(
      book([
        ["แบบบันทึกคะแนน"],
        [],
        [` ${CODE} `, " Quiz ", null, 5],
        ["001", 7],
        [],
        ["  ", ""],
        [null, 0],
      ]),
    )
    expect(table.headerRow).toBe(3)
    expect(table.headers).toEqual([CODE, "Quiz", "", "5"])
    expect(table.rows.map((r) => r.row)).toEqual([4, 7])
    expect(table.rows[0]!.cells.slice(0, 2)).toEqual(["001", 7])
  })

  it("looks for the header in the first 30 rows only", () => {
    expect(readTable(book([...filler(29), [CODE]])).headerRow).toBe(30)
    expect(() => readTable(book([...filler(30), [CODE]]))).toThrow(
      `ไม่พบหัวคอลัมน์ "${CODE}" ในคอลัมน์ A`,
    )
  })

  it("wants the header in column A", () => {
    expect(() => readTable(book([["ลำดับ", CODE]]))).toThrow("ไม่พบหัวคอลัมน์")
  })

  it(`takes ${MAX_ROWS} data rows and no more`, () => {
    const rows = (n: number) => [[CODE], ...Array.from({ length: n }, (_, i) => [`${i}`])]
    expect(readTable(book(rows(MAX_ROWS))).rows).toHaveLength(MAX_ROWS)
    expect(() => readTable(book(rows(MAX_ROWS + 1)))).toThrow(`ไม่เกิน ${MAX_ROWS} แถว`)
  })

  it("takes 5 sheets and no more", () => {
    const sheets = (n: number) => Array.from({ length: n }, () => [[CODE]])
    expect(readTable(book(...sheets(5))).rows).toEqual([])
    expect(() => readTable(book(...sheets(6)))).toThrow("ไม่เกิน 5 ชีต")
  })

  it("refuses a formula in any cell of the first sheet (S-6)", () => {
    const wb = XLSX.utils.book_new()
    const ws = XLSX.utils.aoa_to_sheet([[CODE], ["001", 1]])
    ws["B2"] = { t: "n", v: 2, f: "1+1" }
    XLSX.utils.book_append_sheet(wb, ws, "s")
    const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer
    expect(() => readTable(buf)).toThrow("ไฟล์มีสูตร")
  })

  it("refuses anything that is not a ZIP as a 400, whatever its name", () => {
    const csv = Buffer.from(`${CODE},a\n001,1\n`)
    expect(() => readTable(csv)).toThrow(ExcelFileError)
    expect(() => readTable(csv)).toThrow("ไฟล์ต้องเป็น Excel (.xlsx)")
  })

  it("says it cannot read a broken ZIP", () => {
    expect(() => readTable(Buffer.from("PK\x03\x04 broken"))).toThrow("อ่านไฟล์ Excel ไม่ได้")
  })
})

describe("isXlsx", () => {
  it("needs all four ZIP magic bytes", () => {
    expect(isXlsx(Buffer.from([0x50, 0x4b, 0x03, 0x04]))).toBe(true)
    expect(isXlsx(Buffer.from([0x50, 0x4b, 0x05, 0x06]))).toBe(false)
    expect(isXlsx(Buffer.from([0x50, 0x4b]))).toBe(false)
  })
})

describe("cell text", () => {
  it("reads a cell as trimmed text, empty when blank", () => {
    expect([null, undefined, 0, 6604101001, "  x "].map(asText)).toEqual([
      "",
      "",
      "0",
      "6604101001",
      "x",
    ])
  })

  it.each(["=1+1", "+66", "-1", "@cmd"])("neutralises %s (S-7)", (v) => {
    expect(safeText(v)).toBe(`'${v}`)
  })

  it("leaves other text alone", () => {
    expect(safeText("a=b-c")).toBe("a=b-c")
  })

  it("names a score column with its full marks and id", () => {
    expect(activityHeader({ id: "a1", name: "Quiz", maxScore: 20 })).toBe("Quiz (เต็ม 20) [a1]")
  })
})

describe("buildWorkbook contents", () => {
  const sheet = {
    name: "n".repeat(40),
    title: "=title",
    info: [["=k", "@v"]] as [string, string][],
    head: [CODE, "+head"],
    rows: [
      [6604101001, -5],
      ["007", "=HYPERLINK()"],
      [null, null],
    ],
  }
  const wb = XLSX.read(buildWorkbook([sheet]), { type: "buffer", cellNF: true })
  const ws = wb.Sheets[wb.SheetNames[0]!]!

  it("lays out title, label lines and table with formulas neutralised", () => {
    expect(
      XLSX.utils.sheet_to_json(ws, { header: 1, defval: null, blankrows: true }).slice(0, 7),
    ).toEqual([
      ["'=title", null],
      [null, null],
      ["'=k", "'@v"],
      [null, null],
      [CODE, "'+head"],
      ["6604101001", -5],
      ["007", "'=HYPERLINK()"],
    ])
  })

  it("writes the codes of column A as text cells, other numbers as numbers", () => {
    expect(ws["A6"]).toMatchObject({ t: "s", v: "6604101001", z: "@" })
    expect(ws["A7"]).toMatchObject({ t: "s", v: "007", z: "@" })
    expect(ws["B6"]).toMatchObject({ t: "n", v: -5 })
  })

  it("cuts a sheet name to Excel's 31 characters", () => {
    expect(wb.SheetNames).toEqual(["n".repeat(31)])
  })

  it("widens column A for a long label of the header block", () => {
    const buf = buildWorkbook([
      { name: "s", title: "t", info: [["L".repeat(30), "v"]], head: ["a", "b"], rows: [] },
    ])
    const cols = XLSX.read(buf, { type: "buffer", cellStyles: true }).Sheets["s"]!["!cols"]!
    expect(cols.map((c) => Math.round(c.wch!))).toEqual([32, 12])
  })
})

import * as XLSX from "xlsx"
import { afterEach, describe, expect, it, vi } from "vitest"
import { buildWorkbook, fileStamp } from "./excel.js"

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

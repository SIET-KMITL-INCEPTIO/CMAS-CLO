import { cleanup, renderHook, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { ReactNode } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { useImportPreview, type ImportKind } from "./useImportPreview.ts"

/** Two answers of different shapes become the one preview the dialog shows. */
const scores = vi.hoisted(() => ({ previewImport: vi.fn() }))
const roster = vi.hoisted(() => ({ previewImport: vi.fn() }))
vi.mock("./scores.api.ts", () => ({ scoresApi: scores }))
vi.mock("../students/students.api.ts", () => ({ studentsApi: roster }))

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

async function check(kind: ImportKind) {
  const client = new QueryClient()
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
  const { result } = renderHook(() => useImportPreview(kind, "k1"), { wrapper })
  result.current.mutate(new File(["x"], "f.xlsx"))
  await waitFor(() => expect(result.current.data).toBeDefined())
  return result.current.data!
}

describe("useImportPreview", () => {
  it("a student already in the course is skipped: neither added nor failed", async () => {
    const row = { name: "ก", errorCode: null, message: null }
    roster.previewImport.mockResolvedValue({
      previewToken: "t",
      summary: { total: 3, add: 1, failed: 1 },
      rows: [
        { ...row, row: 2, studentCode: "1", status: "ADD" },
        { ...row, row: 3, studentCode: "2", status: "EXISTS", message: "มีในรายวิชาแล้ว" },
        { ...row, row: 4, studentCode: "", status: "ERROR", message: "ไม่ได้กรอกรหัส" },
      ],
    })
    const p = await check("roster")
    expect(p.summary).toEqual({ total: 3, ok: 1, failed: 1 })
    expect(p.rows.map((r) => [r.status, r.message])).toEqual([
      ["OK", null],
      ["SKIP", "มีในรายวิชาแล้ว"],
      ["ERROR", "ไม่ได้กรอกรหัส"],
    ])
  })

  it("a column that is no activity gets a note; a matched one does not (FR-69)", async () => {
    scores.previewImport.mockResolvedValue({
      previewToken: "t",
      fileName: "f.xlsx",
      summary: { total: 1, ok: 1, failed: 0 },
      columns: [
        { header: "Quiz", activityId: "a1", matched: true },
        { header: "Quizz", activityId: null, matched: false },
      ],
      rows: [
        {
          row: 2,
          studentCode: "1",
          status: "OK",
          values: { a1: 0, a2: "EXCUSED" },
          errorCode: null,
          message: null,
        },
      ],
    })
    const p = await check("scores")
    expect(p.notes).toEqual(["คอลัมน์ “Quizz” ไม่ตรงกับกิจกรรมใด"])
    expect(p.rows[0]!.extra).toBe("2 ช่อง")
  })
})

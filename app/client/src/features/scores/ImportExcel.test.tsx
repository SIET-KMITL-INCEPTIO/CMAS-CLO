import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "../../lib/apiClient.ts"
import { ImportExcel } from "./ImportExcel.tsx"

const api = vi.hoisted(() => ({
  previewImport: vi.fn(),
  commitImport: vi.fn(),
  uploadErrors: vi.fn(),
}))
const roster = vi.hoisted(() => ({ previewImport: vi.fn(), commitImport: vi.fn() }))
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }))
vi.mock("./scores.api.ts", () => ({ scoresApi: api }))
vi.mock("../students/students.api.ts", () => ({ studentsApi: roster }))
vi.mock("sonner", () => ({ toast }))

const preview = (previewToken: string, ok: number, failed: number) => ({
  previewToken,
  summary: { total: ok + failed, ok, failed },
  rows: [],
  columns: [],
})

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

const show = (kind: "scores" | "roster" = "scores") =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ImportExcel kind={kind} courseId="k1" onClose={() => {}} />
    </QueryClientProvider>,
  )
const choose = (name: string) =>
  fireEvent.change(screen.getByLabelText("เลือกไฟล์ Excel"), {
    target: { files: [new File(["x"], name)] },
  })
const checkFile = () => fireEvent.click(screen.getByText("ตรวจไฟล์"))

async function openAndCheck() {
  const view = show()
  choose("s.xlsx")
  checkFile()
  fireEvent.click(await screen.findByText("ยืนยันนำเข้า 2 แถว"))
  return view
}

describe("confirming an import", () => {
  it("says what changed and checks the file again when the course moved (#175)", async () => {
    api.previewImport
      .mockResolvedValueOnce(preview("t1", 2, 0))
      .mockResolvedValueOnce(preview("t2", 1, 1))
    api.commitImport.mockRejectedValueOnce(new ApiError(409, "7701 Quiz เปลี่ยน"))
    await openAndCheck()
    expect(await screen.findByText("ยืนยันนำเข้า 1 แถว")).toBeTruthy()
    expect(toast.error).toHaveBeenCalledWith("7701 Quiz เปลี่ยน")
    expect(api.previewImport).toHaveBeenCalledTimes(2)
  })

  it("does not check again after any other error", async () => {
    api.previewImport.mockResolvedValueOnce(preview("t1", 2, 0))
    api.commitImport.mockRejectedValueOnce(new ApiError(500, "ล่ม"))
    await openAndCheck()
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("ล่ม"))
    expect(api.previewImport).toHaveBeenCalledTimes(1)
  })

  it("a double click imports once: the second would be refused", async () => {
    api.previewImport.mockResolvedValue(preview("t1", 2, 0))
    api.commitImport
      .mockResolvedValueOnce({ uploadLogId: "u1", recordsOk: 2, recordsFail: 0 })
      .mockRejectedValue(new ApiError(422, "ผลตรวจไฟล์หมดอายุ"))
    show()
    choose("s.xlsx")
    checkFile()
    const confirm = await screen.findByText("ยืนยันนำเข้า 2 แถว")
    fireEvent.click(confirm)
    fireEvent.click(confirm)
    expect(await screen.findByText("นำเข้าเสร็จแล้ว")).toBeTruthy()
    expect(api.commitImport).toHaveBeenCalledOnce()
    expect(toast.error).not.toHaveBeenCalled()
  })

  it("can be confirmed again after a failure", async () => {
    api.previewImport.mockResolvedValue(preview("t1", 2, 0))
    api.commitImport.mockRejectedValueOnce(new ApiError(500, "ล่ม")).mockResolvedValueOnce({})
    await openAndCheck()
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("ล่ม"))
    fireEvent.click(screen.getByText("ยืนยันนำเข้า 2 แถว"))
    expect(await screen.findByText("นำเข้าเสร็จแล้ว")).toBeTruthy()
  })

  it("rows that failed come back as a report (FR-68)", async () => {
    api.previewImport.mockResolvedValue(preview("t1", 2, 1))
    api.commitImport.mockResolvedValue({ uploadLogId: "u1", recordsOk: 2, recordsFail: 1 })
    api.uploadErrors.mockResolvedValue(undefined)
    await openAndCheck()
    fireEvent.click(await screen.findByText("ดาวน์โหลดรายงานแถวที่ไม่ผ่าน"))
    expect(api.uploadErrors).toHaveBeenCalledWith("u1")
  })

  it("offers no report when every row passed", async () => {
    api.previewImport.mockResolvedValue(preview("t1", 2, 0))
    api.commitImport.mockResolvedValue({ uploadLogId: "u1", recordsOk: 2, recordsFail: 0 })
    await openAndCheck()
    expect(await screen.findByText("นำเข้าเสร็จแล้ว")).toBeTruthy()
    expect(screen.queryByText("ดาวน์โหลดรายงานแถวที่ไม่ผ่าน")).toBeNull()
  })

  it("the result is told after the dialog was dismissed", async () => {
    let fail: (e: Error) => void = () => {}
    let pass: (r: unknown) => void = () => {}
    api.previewImport.mockResolvedValue(preview("t1", 2, 0))
    api.commitImport
      .mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)))
      .mockImplementationOnce(() => new Promise((resolve) => (pass = resolve)))
    const first = await openAndCheck()
    await waitFor(() => expect(api.commitImport).toHaveBeenCalledTimes(1))
    first.unmount()
    fail(new ApiError(500, "ล่ม"))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("ล่ม"))

    const second = await openAndCheck()
    await waitFor(() => expect(api.commitImport).toHaveBeenCalledTimes(2))
    second.unmount()
    pass({ uploadLogId: "u1", recordsOk: 1, recordsFail: 1 })
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("บันทึกได้ 1 แถว · ไม่ผ่าน 1 แถว"),
    )
  })
})

describe("checking a file", () => {
  it("with nothing to import there is nothing to confirm", async () => {
    roster.previewImport.mockResolvedValue({
      previewToken: "t1",
      summary: { total: 1, add: 0, failed: 0 },
      rows: [
        {
          row: 2,
          studentCode: "6601",
          name: "ก",
          status: "EXISTS",
          errorCode: null,
          message: "มีในรายวิชาแล้ว",
        },
      ],
    })
    show("roster")
    choose("r.xlsx")
    checkFile()
    const confirm = await screen.findByText<HTMLButtonElement>("ยืนยันนำเข้า 0 คน")
    expect(confirm.disabled).toBe(true)
    expect(screen.getByText("มีในรายวิชาแล้ว")).toBeTruthy()
    expect(screen.queryByText(/ไม่ผ่าน/)).toBeNull()
  })

  it("a second file chosen during the first check shows its own result", async () => {
    let answerFirst: (r: unknown) => void = () => {}
    api.previewImport
      .mockImplementationOnce(() => new Promise((resolve) => (answerFirst = resolve)))
      .mockResolvedValueOnce(preview("t2", 7, 0))
    show()
    choose("one.xlsx")
    checkFile()
    await waitFor(() => expect(api.previewImport).toHaveBeenCalledTimes(1))
    choose("two.xlsx")
    await waitFor(() =>
      expect(screen.getByText<HTMLButtonElement>("ตรวจไฟล์").disabled).toBe(false),
    )
    checkFile()
    expect(await screen.findByText("ยืนยันนำเข้า 7 แถว")).toBeTruthy()
    answerFirst(preview("t1", 2, 0))
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.getByText("ยืนยันนำเข้า 7 แถว")).toBeTruthy()
    expect(screen.getByText(/two\.xlsx/)).toBeTruthy()
  })

  it("the first file's late result is not shown under the second file's name", async () => {
    let answerFirst: (r: unknown) => void = () => {}
    api.previewImport.mockImplementationOnce(
      () => new Promise((resolve) => (answerFirst = resolve)),
    )
    show()
    choose("one.xlsx")
    checkFile()
    await waitFor(() => expect(api.previewImport).toHaveBeenCalledTimes(1))
    choose("two.xlsx")
    answerFirst(preview("t1", 2, 0))
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.queryByText("ยืนยันนำเข้า 2 แถว")).toBeNull()
  })
})

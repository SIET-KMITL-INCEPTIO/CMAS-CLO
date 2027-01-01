import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "../../lib/apiClient.ts"
import { useAuthStore } from "../auth/useAuthStore.ts"
import type { Course } from "../courses/course.types.ts"
import type { GridStudent } from "../scores/score.types.ts"
import Roster from "./Roster.page.tsx"

/** What the roster's buttons send, over a stand-in server. Paging and courses: Roster.page.test.tsx. */
const api = vi.hoisted(() => ({
  get: vi.fn(),
  getWithMeta: vi.fn(),
  post: vi.fn(),
  delete: vi.fn(),
  download: vi.fn(),
}))
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), message: vi.fn() }))
vi.mock("../../lib/apiClient.ts", async (real) => ({ ...(await real<object>()), apiClient: api }))
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), toast) }))

const student = (n: number, status: GridStudent["status"] = "ENROLLED"): GridStudent => ({
  id: `s${n}`,
  studentCode: `6600${n}`,
  name: `คนที่ ${n}`,
  status,
  scores: { a: 5 },
})
let students: GridStudent[]
let activities: object[]
let workbook: boolean

beforeEach(() => {
  students = [student(1), student(2), student(3, "WITHDRAWN")]
  activities = [{ id: "a", name: "งาน a", maxScore: 10, passScore: 5, closedAt: null }]
  workbook = true
  api.get.mockImplementation(async (path: string) =>
    path === "/excel/addin" ? { workbook: { available: workbook } } : [],
  )
  api.getWithMeta.mockImplementation(async (path: string) =>
    path.includes("/scores?")
      ? {
          data: { activities, students },
          meta: { total: students.length, page: 1, perPage: 200, progress: {} },
        }
      : { data: [], meta: { total: 0 } },
  )
  // As StudentsService: a second withdraw (or restore) of the same student is refused.
  api.post.mockImplementation(async (path: string) => {
    const [, , id, what] = path.split("/")
    const to = what === "withdraw" ? "WITHDRAWN" : "ENROLLED"
    if (students.find((s) => s.id === id)!.status === to)
      throw new ApiError(422, "นักศึกษาคนนี้ถอนรายวิชาแล้ว")
    students = students.map((s) => (s.id === id ? { ...s, status: to } : s))
  })
  api.delete.mockImplementation(async (path: string) => {
    students = students.filter((s) => !path.includes(`/${s.id}?`))
  })
  api.download.mockResolvedValue(undefined)
  useAuthStore.setState({
    me: {
      id: "u1",
      email: "a@kmitl.ac.th",
      name: "สมชาย",
      role: "INSTRUCTOR",
      status: "ACTIVE",
      courseCount: 1,
    },
  })
})
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
  useAuthStore.setState({ me: null })
})

function show() {
  const course = { id: "k1", passCriteria: 50, instructors: [{ userId: "u1" }] } as Course
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={["/page"]}>
        <Routes>
          <Route element={<Outlet context={{ course }} />}>
            <Route path="/page" element={<Roster />} />
          </Route>
          <Route path="/excel/link" element={<p>add-in page</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}
const open = async () => {
  show()
  await screen.findByText("66001")
}
const row = (code: string) => within(screen.getByText(code).closest("tr")!)
const inRow = (code: string, name: string) =>
  fireEvent.click(row(code).getByRole("button", { name }))
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }))
const group = (name: string) => within(screen.getByRole("group", { name }))

describe("Roster: withdraw and restore", () => {
  it("withdraws, and the row then offers คืนสถานะ", async () => {
    await open()
    inRow("66001", "ถอน")
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("66001 ถอนรายวิชาแล้ว — คะแนนเดิมยังอยู่"),
    )
    expect(api.post.mock.calls).toEqual([["/students/s1/withdraw"]])
    await waitFor(() => expect(row("66001").queryByRole("button", { name: "ถอน" })).toBeNull())
  })

  it("restores", async () => {
    await open()
    inRow("66003", "คืนสถานะ")
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("66003 กลับเข้ารายวิชาแล้ว"))
    expect(api.post.mock.calls).toEqual([["/students/s3/restore"]])
  })

  it.each([
    ["66001", "ถอน"],
    ["66003", "คืนสถานะ"],
  ])("a refusal for %s (%s) is told, and can be tried again", async (code, name) => {
    api.post.mockRejectedValueOnce(new ApiError(422, "เกรดถูกตรึงแล้ว"))
    await open()
    inRow(code, name)
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("เกรดถูกตรึงแล้ว"))
    inRow(code, name)
    await waitFor(() => expect(toast.success).toHaveBeenCalledOnce())
  })

  it.each([
    ["66001", "ถอน"],
    ["66003", "คืนสถานะ"],
  ])("a double click on %s %s succeeds once, with no error", async (code, name) => {
    await open()
    inRow(code, name)
    inRow(code, name)
    await waitFor(() => expect(toast.success).toHaveBeenCalledOnce())
    expect(api.post).toHaveBeenCalledOnce()
    expect(toast.error).not.toHaveBeenCalled()
  })

  it("two students one after the other: both answers are told", async () => {
    await open()
    api.post.mockRejectedValueOnce(new ApiError(422, "เกรดถูกตรึงแล้ว"))
    inRow("66001", "ถอน")
    inRow("66002", "ถอน")
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("66002 ถอนรายวิชาแล้ว — คะแนนเดิมยังอยู่"),
    )
    expect(toast.error).toHaveBeenCalledWith("เกรดถูกตรึงแล้ว")
  })
})

describe("Roster: add, edit and delete", () => {
  it("เพิ่มนักศึกษา and แก้ไข open the form, empty or filled", async () => {
    await open()
    const code = () => screen.getByLabelText<HTMLInputElement>(/^รหัสนักศึกษา/)
    press("เพิ่มนักศึกษา")
    expect(code().value).toBe("")
    press("ยกเลิก")
    inRow("66002", "แก้ไข")
    expect(code().value).toBe("66002")
  })

  const confirm = () => press("ลบนักศึกษา")

  it("deletes with the confirmation the server asks for", async () => {
    await open()
    inRow("66001", "ลบ")
    confirm()
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("ลบ 66001 แล้ว"))
    expect(api.delete.mock.calls).toEqual([["/students/s1?confirm=true"]])
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  it("a refused delete keeps the question open", async () => {
    api.delete.mockRejectedValue(new ApiError(500, "ระบบขัดข้อง"))
    await open()
    inRow("66001", "ลบ")
    confirm()
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("ระบบขัดข้อง"))
    expect(screen.getByRole("dialog")).toBeTruthy()
    press("ยกเลิก")
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  it("the delete button is off while it is on its way", async () => {
    api.delete.mockReturnValue(new Promise(() => {}))
    await open()
    inRow("66001", "ลบ")
    confirm()
    const button = screen.getByRole<HTMLButtonElement>("button", { name: "ลบนักศึกษา" })
    await waitFor(() => expect(button.disabled).toBe(true))
    confirm()
    expect(api.delete).toHaveBeenCalledOnce()
  })
})

describe("Roster: Excel", () => {
  const openExcel = async () => {
    await open()
    press("Excel")
    await screen.findByRole("dialog", { name: "นำเข้า / ส่งออก Excel" })
  }
  const WORKBOOK = "ดาวน์โหลดไฟล์กรอกคะแนน (.xlsm)"

  it.each([
    ["รายชื่อนักศึกษา", "/courses/k1/students/export", "roster-export.xlsx"],
    ["คะแนน", "/courses/k1/scores/export", "scores-export.xlsx"],
  ])("ส่งออก %s downloads it, and a failure is told", async (label, path, file) => {
    await openExcel()
    const send = () => fireEvent.click(group(label).getByRole("button", { name: "ส่งออก" }))
    send()
    expect(api.download.mock.calls).toEqual([[path, file]])
    api.download.mockRejectedValue(new ApiError(500, "ระบบขัดข้อง"))
    send()
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("ระบบขัดข้อง"))
  })

  it.each(["รายชื่อนักศึกษา", "คะแนน"])(
    "นำเข้า %s swaps this dialog for the import",
    async (label) => {
      await openExcel()
      fireEvent.click(group(label).getByRole("button", { name: "นำเข้า" }))
      const dialogs = await screen.findAllByRole("dialog")
      expect(dialogs).toHaveLength(1)
      expect(dialogs[0]!.getAttribute("aria-label")).not.toBe("นำเข้า / ส่งออก Excel")
      press("ปิด")
      expect(screen.queryByRole("dialog")).toBeNull()
    },
  )

  it("the workbook button is off while the file is coming, and back after a failure", async () => {
    let fail: (e: Error) => void = () => {}
    api.download.mockImplementation(() => new Promise((_, reject) => (fail = reject)))
    await openExcel()
    await waitFor(() =>
      expect(screen.getByRole<HTMLButtonElement>("button", { name: WORKBOOK }).disabled).toBe(
        false,
      ),
    )
    press(WORKBOOK)
    expect(api.download).toHaveBeenCalledWith("/courses/k1/excel-workbook", "CMAS.xlsm")
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "กำลังดาวน์โหลด…" }).disabled,
    ).toBe(true)
    fail(new ApiError(404, "ไม่พบไฟล์"))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("ไม่พบไฟล์"))
    expect(await screen.findByRole("button", { name: WORKBOOK })).toBeTruthy()
  })

  it("an unpublished workbook cannot be asked for, and the add-in is the other way", async () => {
    workbook = false
    await openExcel()
    expect(await screen.findByText(/ยังไม่เปิดให้ดาวน์โหลด/)).toBeTruthy()
    expect(screen.getByRole<HTMLButtonElement>("button", { name: WORKBOOK }).disabled).toBe(true)
    fireEvent.click(screen.getByRole("link", { name: "ใช้ add-in แทน" }))
    expect(await screen.findByText("add-in page")).toBeTruthy()
  })
})

describe("Roster: what the page says", () => {
  it("ประวัติการแก้ opens and closes the change history", async () => {
    await open()
    press("ประวัติการแก้")
    await screen.findByRole("dialog", { name: "ประวัติการแก้คะแนน" })
    press("ปิด")
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  it("students but no activity: says to make one first", async () => {
    activities = []
    show()
    expect(await screen.findByText("3 คน · ยังไม่มีกิจกรรมให้กรอกคะแนน")).toBeTruthy()
  })

  it("nobody yet: the empty page opens the form", async () => {
    students = []
    show()
    await screen.findByText("ยังไม่มีรายชื่อนักศึกษา")
    fireEvent.click(screen.getAllByRole("button", { name: "เพิ่มนักศึกษา" }).at(-1)!)
    expect(screen.getByRole("dialog", { name: "เพิ่มนักศึกษาเข้ารายวิชา" })).toBeTruthy()
  })

  it("a roster that cannot be read is not called empty", async () => {
    api.getWithMeta.mockRejectedValue(new ApiError(500, "ระบบขัดข้อง"))
    show()
    expect((await screen.findByRole("alert")).textContent).toContain("ระบบขัดข้อง")
    expect(screen.queryByText("ยังไม่มีรายชื่อนักศึกษา")).toBeNull()
  })
})

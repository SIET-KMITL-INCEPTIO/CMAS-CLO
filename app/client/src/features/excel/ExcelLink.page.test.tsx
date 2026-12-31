import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "../../lib/apiClient.ts"
import { useAuthStore } from "../auth/useAuthStore.ts"
import type { CourseWithReadiness } from "../courses/course.types.ts"
import ExcelLink from "./ExcelLink.page.tsx"

const courses = vi.hoisted(() => ({ list: vi.fn() }))
const excel = vi.hoisted(() => ({ approve: vi.fn(), links: vi.fn(), release: vi.fn() }))
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock("../courses/courses.api.ts", () => ({ coursesApi: courses }))
vi.mock("./excel.api.ts", () => ({ excelApi: excel }))
vi.mock("sonner", () => ({ toast }))

const course = (id: string, teacher: string) =>
  ({
    id,
    code: id.toUpperCase(),
    name: `วิชา ${id}`,
    section: "01",
    semester: 1,
    year: 2569,
    instructors: [{ userId: teacher, name: "ผู้สอน" }],
  }) as CourseWithReadiness

beforeEach(() => {
  courses.list.mockResolvedValue({
    courses: [course("k1", "u1"), course("k2", "u1"), course("k3", "u2")],
    meta: {},
  })
  excel.links.mockResolvedValue([])
  excel.release.mockResolvedValue({
    version: "0.4.0",
    sha256: null,
    platforms: [],
    workbook: { version: "0.4.0", available: true },
  })
  excel.approve.mockResolvedValue({ approved: true })
  useAuthStore.setState({
    me: {
      id: "u1",
      email: "a@kmitl.ac.th",
      name: "สมชาย",
      role: "INSTRUCTOR",
      status: "ACTIVE",
      courseCount: 2,
    },
  })
})
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
  useAuthStore.setState({ me: null })
})

const show = (query = "") =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={[`/excel/link${query}`]}>
        <ExcelLink />
      </MemoryRouter>
    </QueryClientProvider>,
  )
const codeBox = () => screen.findByLabelText<HTMLInputElement>(/รหัสจาก Excel/)
const courseBox = () => screen.getByLabelText<HTMLSelectElement>(/รายวิชา/)
const connect = async (code: string) => {
  fireEvent.change(await codeBox(), { target: { value: code } })
  fireEvent.click(screen.getByRole("button", { name: "เชื่อมต่อ" }))
}

describe("ExcelLink", () => {
  it("offers only the courses the caller teaches", async () => {
    show()
    await codeBox()
    expect([...courseBox().options].map((o) => o.value)).toEqual(["k1", "k2"])
  })

  it("starts on the ?course= and ?code= it was opened with", async () => {
    show("?code=abcd2345&course=k2")
    expect((await codeBox()).value).toBe("ABCD-2345")
    expect(courseBox().value).toBe("k2")
  })

  it("a code one character short is refused here and nothing is sent", async () => {
    show()
    await connect("ABCD234")
    expect(screen.getByText("กรอกรหัส 8 ตัวตามที่ Excel แสดง")).toBeTruthy()
    expect((await codeBox()).getAttribute("aria-invalid")).toBe("true")
    expect(excel.approve).not.toHaveBeenCalled()
  })

  it("sends the code as the server knows it, with the course chosen", async () => {
    show()
    await codeBox()
    fireEvent.change(courseBox(), { target: { value: "k2" } })
    await connect("abcd 2345")
    await waitFor(() => expect(toast.success).toHaveBeenCalledOnce())
    expect(excel.approve.mock.calls).toEqual([[{ userCode: "ABCD2345", courseId: "k2" }]])
    expect((await codeBox()).value).toBe("")
  })

  it("shows the server's refusal and keeps the code to correct", async () => {
    excel.approve.mockRejectedValue(new ApiError(404, "รหัสไม่ถูกต้องหรือหมดอายุ"))
    show()
    await connect("ABCD2345")
    expect(await screen.findByText("รหัสไม่ถูกต้องหรือหมดอายุ")).toBeTruthy()
    expect((await codeBox()).value).toBe("ABCD-2345")
    expect(toast.success).not.toHaveBeenCalled()
  })

  it("someone who teaches nothing is told so and gets no form", async () => {
    courses.list.mockResolvedValue({ courses: [course("k3", "u2")], meta: {} })
    show()
    expect(await screen.findByText("คุณยังไม่ได้เป็นผู้สอนของรายวิชาใด")).toBeTruthy()
    expect(screen.queryByRole("button", { name: "เชื่อมต่อ" })).toBeNull()
  })
})

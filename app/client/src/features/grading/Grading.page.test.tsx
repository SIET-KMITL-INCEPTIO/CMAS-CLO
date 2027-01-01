import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "../../lib/apiClient.ts"
import { useAuthStore } from "../auth/useAuthStore.ts"
import type { Course } from "../courses/course.types.ts"
import Grading from "./Grading.page.tsx"
import type { Grading as GradingData, GradingStudent } from "./grading.types.ts"

/** The grading page over a stand-in server; the pieces it is made of have their own tests. */
const api = vi.hoisted(() => ({
  getWithMeta: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  delete: vi.fn(),
  download: vi.fn(),
}))
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }))
vi.mock("../../lib/apiClient.ts", async (real) => ({ ...(await real<object>()), apiClient: api }))
vi.mock("sonner", () => ({ toast }))

const student = (n: number, over: Partial<GradingStudent> = {}): GradingStudent => ({
  studentId: `s${n}`,
  studentCode: `00${n}`,
  name: `คนที่ ${n}`,
  status: "ENROLLED",
  totalPercent: 50 + n * 10,
  complete: true,
  tScore: null,
  derivedGrade: "A",
  issuedGrade: null,
  overrideReason: null,
  ...over,
})
let data: Omit<GradingData, "meta">
const freeze = () => {
  data.frozen = true
  data.students = data.students.map((s) => (s.complete ? { ...s, issuedGrade: s.derivedGrade } : s))
}

beforeEach(() => {
  data = {
    gradeScale: "LETTER",
    gradeMethod: "CRITERION_REFERENCED",
    passCriteria: 50,
    passCriteriaSource: "LADDER",
    bands: [
      { grade: "A", minValue: 80, maxValue: 100, count: 1, isPassFloor: false, isFail: false },
      { grade: "D", minValue: 50, maxValue: 80, count: 1, isPassFloor: true, isFail: false },
      { grade: "F", minValue: 0, maxValue: 50, count: 0, isPassFloor: false, isFail: true },
    ],
    frozen: false,
    students: [
      student(1),
      student(2),
      student(3, { totalPercent: null, complete: false, derivedGrade: null }),
    ],
    stats: { n: 2, mean: 65, sd: 5 },
  }
  api.getWithMeta.mockImplementation(async () => ({ data: { ...data }, meta: { warnings: [] } }))
  api.post.mockImplementation(async () => {
    freeze()
    return { issued: 2, skipped: 1 }
  })
  api.put.mockResolvedValue({})
  api.delete.mockResolvedValue({ unfrozen: 2 })
  api.download.mockResolvedValue(undefined)
})
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
  useAuthStore.setState({ me: null })
})

function show(role: "INSTRUCTOR" | "ADMIN" = "INSTRUCTOR") {
  useAuthStore.setState({
    me: { id: "u1", email: "a@kmitl.ac.th", name: "สมชาย", role, status: "ACTIVE", courseCount: 1 },
  })
  const course = { id: "k1", instructors: [{ userId: "u1", name: "สมชาย" }] } as Course
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {/* Not the page's own path: there the setup bar would load its three lists too. */}
      <MemoryRouter initialEntries={["/page"]}>
        <Routes>
          <Route element={<Outlet context={{ course }} />}>
            <Route path="/page" element={<Grading />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}
const open = async (role?: "INSTRUCTOR" | "ADMIN") => {
  show(role)
  await screen.findByText("001")
}
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name })
const press = (name: string | RegExp) => fireEvent.click(button(name))
const row = (text: string) => within(screen.getByText(text).closest("tr")!)
const dialog = async () => within(await screen.findByRole("dialog"))

describe("Grading: ประมวลผลเกรด", () => {
  it("freezes, tells how many were skipped, and shows the grades as frozen", async () => {
    await open()
    press("ประมวลผลเกรด")
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("ตรึงเกรดแล้ว 2 คน · ข้าม 1 คนที่คะแนนไม่ครบ"),
    )
    expect(api.post.mock.calls).toEqual([["/courses/k1/grading/run"]])
    expect(await screen.findByRole("button", { name: "ยกเลิกการตรึงเกรด" })).toBeTruthy()
  })

  it("does not mention skipping when nobody was", async () => {
    api.post.mockResolvedValue({ issued: 3, skipped: 0 })
    await open()
    press("ประมวลผลเกรด")
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("ตรึงเกรดแล้ว 3 คน"))
  })

  it("a refusal is told and nothing is frozen", async () => {
    api.post.mockRejectedValue(new ApiError(422, "น้ำหนักรวมไม่ครบ 100%"))
    await open()
    press("ประมวลผลเกรด")
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("น้ำหนักรวมไม่ครบ 100%"))
    expect(screen.queryByRole("button", { name: "ยกเลิกการตรึงเกรด" })).toBeNull()
  })

  it("is off while it runs", async () => {
    api.post.mockReturnValue(new Promise(() => {}))
    await open()
    press("ประมวลผลเกรด")
    await waitFor(() => expect(button("ประมวลผลเกรด").disabled).toBe(true))
    press("ประมวลผลเกรด")
    expect(api.post).toHaveBeenCalledOnce()
  })
})

describe("Grading: ยกเลิกการตรึงเกรด", () => {
  beforeEach(() => {
    freeze()
    data.students[0] = { ...data.students[0]!, overrideReason: "สอบซ่อม" }
  })
  const ask = async () => {
    await open()
    press("ยกเลิกการตรึงเกรด")
    return dialog()
  }

  it("says how many grades and overrides go, and confirms to the server", async () => {
    const box = await ask()
    expect(box.getByRole("row", { name: "เกรดที่ตรึงไว้ 2" })).toBeTruthy()
    expect(box.getByRole("row", { name: "เกรดที่ปรับเอง (ไปด้วย) 1" })).toBeTruthy()
    fireEvent.click(box.getByRole("button", { name: "ยกเลิกการตรึง" }))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("ยกเลิกการตรึงเกรดแล้ว"))
    expect(api.delete.mock.calls).toEqual([["/courses/k1/grading?confirm=true"]])
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  it("dismissed: nothing is sent", async () => {
    fireEvent.click((await ask()).getByRole("button", { name: "ยกเลิก" }))
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(api.delete).not.toHaveBeenCalled()
  })

  it("a refusal keeps the question open", async () => {
    api.delete.mockRejectedValue(new ApiError(500, "ระบบขัดข้อง"))
    const box = await ask()
    fireEvent.click(box.getByRole("button", { name: "ยกเลิกการตรึง" }))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("ระบบขัดข้อง"))
    expect(screen.getByRole("dialog")).toBeTruthy()
  })

  it("is off while it is on its way", async () => {
    api.delete.mockReturnValue(new Promise(() => {}))
    const box = await ask()
    const confirm = box.getByRole<HTMLButtonElement>("button", { name: "ยกเลิกการตรึง" })
    fireEvent.click(confirm)
    await waitFor(() => expect(confirm.disabled).toBe(true))
    fireEvent.click(confirm)
    expect(api.delete).toHaveBeenCalledOnce()
  })
})

describe("Grading: the ladder", () => {
  it("deleting a band sends the ladder without it", async () => {
    await open()
    fireEvent.click(row("ผ่านขั้นต่ำ").getByRole("button", { name: "ลบ" }))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("ลบระดับเกรด D แล้ว"))
    expect(api.put.mock.calls).toEqual([
      [
        "/courses/k1/grade-bands",
        {
          bands: [
            { grade: "A", minValue: 80 },
            { grade: "F", minValue: 0 },
          ],
        },
      ],
    ])
  })

  it("a refused delete is told", async () => {
    api.put.mockRejectedValue(new ApiError(422, "เกรดถูกตรึงแล้ว"))
    await open()
    fireEvent.click(row("ผ่านขั้นต่ำ").getByRole("button", { name: "ลบ" }))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("เกรดถูกตรึงแล้ว"))
  })

  it("every ลบ is off while one is being saved", async () => {
    api.put.mockReturnValue(new Promise(() => {}))
    await open()
    fireEvent.click(row("ผ่านขั้นต่ำ").getByRole("button", { name: "ลบ" }))
    await waitFor(() =>
      expect(
        screen.getAllByRole<HTMLButtonElement>("button", { name: "ลบ" }).every((b) => b.disabled),
      ).toBe(true),
    )
  })

  it("opens and closes the band form, new and existing, and the settings", async () => {
    await open()
    press("+ ระดับเกรด")
    expect(await screen.findByRole("dialog", { name: "เพิ่มระดับเกรด" })).toBeTruthy()
    press("ปิด")
    fireEvent.click(row("ผ่านขั้นต่ำ").getByRole("button", { name: "แก้ไข" }))
    expect(await screen.findByRole("dialog", { name: "แก้ไขระดับเกรด D" })).toBeTruthy()
    press("ปิด")
    press("ตั้งค่าการตัดเกรด")
    await dialog()
    press("ปิด")
    expect(screen.queryByRole("dialog")).toBeNull()
  })
})

describe("Grading: the students", () => {
  it("sorts by total both ways, a missing total as the lowest", async () => {
    await open()
    const codes = () => screen.getAllByText(/^00\d$/).map((e) => e.textContent)
    expect(codes()).toEqual(["002", "001", "003"])
    fireEvent.click(screen.getByText(/รวม \(%\)/))
    expect(codes()).toEqual(["003", "001", "002"])
  })

  it("ปรับเกรด opens for the student of that row", async () => {
    freeze()
    await open()
    fireEvent.click(row("002").getByRole("button", { name: "ปรับเกรด" }))
    expect(await screen.findByRole("dialog", { name: "ปรับเกรด — คนที่ 2" })).toBeTruthy()
    press("ปิด")
    expect(screen.queryByRole("dialog")).toBeNull()
  })
})

describe("Grading: export, access and failure", () => {
  it("exports, and tells when the file does not come", async () => {
    await open()
    press("ส่งออกผลการเรียน")
    expect(api.download).toHaveBeenCalledWith("/courses/k1/grades/export", "grades.xlsx")
    api.download.mockRejectedValue(new ApiError(422, "ยังไม่ได้ตรึงเกรด"))
    press("ส่งออกผลการเรียน")
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("ยังไม่ได้ตรึงเกรด"))
  })

  it("an ADMIN reads it and changes nothing (D-1)", async () => {
    freeze()
    await open("ADMIN")
    for (const name of [/ประมวลผลเกรด/, /ตั้งค่า/, /ส่งออก/, /ตรึง/, "แก้ไข", "ลบ", "ปรับเกรด"])
      expect(screen.queryAllByRole("button", { name })).toEqual([])
  })

  it("a page that cannot be read says so and can be asked for again", async () => {
    api.getWithMeta.mockRejectedValueOnce(new ApiError(500, "ระบบขัดข้อง"))
    show()
    expect((await screen.findByRole("alert")).textContent).toContain("ระบบขัดข้อง")
    press("ลองใหม่")
    expect(await screen.findByText("001")).toBeTruthy()
  })
})

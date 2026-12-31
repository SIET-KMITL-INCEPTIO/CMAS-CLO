import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { useAuthStore } from "../auth/useAuthStore.ts"
import type { Course } from "../courses/course.types.ts"
import type { CellWrite, Grid, GridStudent } from "../scores/score.types.ts"
import Roster from "./Roster.page.tsx"

/** The roster page over a stand-in API that pages the students as the server does. */
const scores = vi.hoisted(() => ({ grid: vi.fn(), put: vi.fn() }))
const students = vi.hoisted(() => ({ remove: vi.fn() }))
vi.mock("../scores/scores.api.ts", () => ({ scoresApi: scores }))
vi.mock("./students.api.ts", () => ({ studentsApi: students }))
vi.mock("../dashboard/dashboard.api.ts", () => ({
  dashboardApi: { classResults: async () => [] },
}))
vi.mock("../excel/excel.api.ts", () => ({
  excelApi: { release: async () => ({ workbook: { available: false } }) },
}))
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), message: vi.fn() }),
}))

const PER_PAGE = 50
const course = (id: string) =>
  ({ id, passCriteria: 50, instructors: [{ userId: "u1", name: "สมชาย" }] }) as Course
/** Student n of a course: id "k1-7", code "k1-007". */
const roster = (id: string, count: number): GridStudent[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `${id}-${i + 1}`,
    studentCode: `${id}-${String(i + 1).padStart(3, "0")}`,
    name: `คนที่ ${i + 1}`,
    status: "ENROLLED",
    scores: { a: 0, b: null },
  }))

let db: Record<string, GridStudent[]>

beforeEach(() => {
  db = { k1: roster("k1", 60), k2: roster("k2", 3) }
  scores.grid.mockImplementation(async (id: string, page: number): Promise<Grid> => {
    const all = db[id]!
    return {
      activities: ["a", "b"].map((a) => ({
        id: a,
        name: `งาน ${a}`,
        maxScore: 10,
        passScore: 5,
        closedAt: null,
      })),
      students: all.slice((page - 1) * PER_PAGE, page * PER_PAGE),
      meta: { total: all.length, page, perPage: PER_PAGE, progress: {} },
    }
  })
  scores.put.mockImplementation(async (id: string, writes: CellWrite[]) => {
    for (const w of writes) {
      db[id] = db[id]!.map((s) =>
        s.id === w.studentId ? { ...s, scores: { ...s.scores, [w.activityId]: w.score } } : s,
      )
    }
    return { written: writes.length, unchanged: 0 }
  })
  students.remove.mockImplementation(async (studentId: string) => {
    for (const id of Object.keys(db)) db[id] = db[id]!.filter((s) => s.id !== studentId)
    return { deleted: true }
  })
  signIn("INSTRUCTOR")
})
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
  useAuthStore.setState({ me: null })
})

const signIn = (role: "INSTRUCTOR" | "ADMIN") =>
  useAuthStore.setState({
    me: {
      id: "u1",
      email: "a@kmitl.ac.th",
      name: "สมชาย",
      role,
      status: "ACTIVE",
      courseCount: 1,
    },
  })

/** Opens a course; `go` moves to another one the way CourseLayout does, without a remount. */
async function open(id: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  // Not the page's own path: there the setup bar would load its three lists too.
  const at = (courseId: string) => (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/page"]}>
        <Routes>
          <Route element={<Outlet context={{ course: course(courseId) }} />}>
            <Route path="/page" element={<Roster />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
  const view = render(at(id))
  await screen.findByText(`${id}-001`)
  return { go: (courseId: string) => view.rerender(at(courseId)) }
}
const nextPage = () => fireEvent.click(screen.getByRole("button", { name: /ถัดไป/ }))
const rowOf = (code: string) => within(screen.getByText(code).closest("tr")!)
const cell = (code: string, activity: string) =>
  screen.getByLabelText<HTMLInputElement>(`คะแนน ${code} · งาน ${activity}`)
const settle = () => act(() => new Promise((r) => setTimeout(r, 20)))

describe("Roster: pages", () => {
  it("60 students at 50 a page are two pages", async () => {
    await open("k1")
    expect(screen.getByText("หน้า 1 / 2 · 60 คน")).toBeTruthy()
    expect(screen.queryByText("k1-051")).toBeNull()
    nextPage()
    expect(await screen.findByText("k1-051")).toBeTruthy()
    expect(screen.getByText("k1-060")).toBeTruthy()
    expect(screen.getByRole<HTMLButtonElement>("button", { name: /ถัดไป/ }).disabled).toBe(true)
  })

  it("deleting the only student of the last page goes back to the page before", async () => {
    db.k1 = roster("k1", 51)
    await open("k1")
    nextPage()
    await screen.findByText("k1-051")
    fireEvent.click(rowOf("k1-051").getByRole("button", { name: "ลบ" }))
    fireEvent.click(await screen.findByRole("button", { name: "ลบนักศึกษา" }))
    expect(await screen.findByText("k1-050")).toBeTruthy()
    expect(students.remove).toHaveBeenCalledWith("k1-51")
    expect(screen.queryByText("ยังไม่มีรายชื่อนักศึกษา")).toBeNull()
  })

  it("a course with nobody in it says so", async () => {
    const { go } = await open("k1")
    db.k2 = []
    go("k2")
    expect(await screen.findByText("ยังไม่มีรายชื่อนักศึกษา")).toBeTruthy()
  })
})

describe("Roster: opening another course", () => {
  it("starts on its first page", async () => {
    const { go } = await open("k1")
    db.k2 = roster("k2", 60)
    nextPage()
    await screen.findByText("k1-051")
    go("k2")
    expect(await screen.findByText("k2-001")).toBeTruthy()
  })

  it("closes a dialog about a student of the course before", async () => {
    const { go } = await open("k1")
    fireEvent.click(rowOf("k1-001").getByRole("button", { name: "ลบ" }))
    await screen.findByRole("dialog")
    go("k2")
    await screen.findByText("k2-001")
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  it("never undoes into it", async () => {
    db.k1 = roster("k1", 3)
    // Both courses are already loaded, so nothing but the course changes.
    const { go } = await open("k2")
    go("k1")
    await screen.findByText("k1-001")
    fireEvent.change(cell("k1-001", "b"), { target: { value: "7" } })
    fireEvent.blur(cell("k1-001", "b"))
    await screen.findByRole("button", { name: "เลิกทำ (1)" })
    go("k2")
    await screen.findByText("k2-001")
    fireEvent.click(screen.getByRole("button", { name: /^เลิกทำ/ }))
    await settle()
    expect(scores.put.mock.calls.map(([id]) => id as string)).toEqual(["k1"])
  })
})

describe("Roster: what the caller may do", () => {
  it("an instructor of the course can type scores and add a student", async () => {
    await open("k2")
    expect(cell("k2-001", "a").disabled).toBe(false)
    expect(screen.getByRole("button", { name: "เพิ่มนักศึกษา" })).toBeTruthy()
  })

  it("without score.edit and student.write the page is read-only", async () => {
    signIn("ADMIN")
    await open("k2")
    expect(cell("k2-001", "a").value).toBe("0")
    expect(screen.getAllByRole<HTMLInputElement>("textbox").every((b) => b.disabled)).toBe(true)
    for (const name of [/^เลิกทำ/, "เติมเต็ม", "ปิดรับ", "เพิ่มนักศึกษา", "แก้ไข", "ถอน", "ลบ"])
      expect(screen.queryAllByRole("button", { name })).toEqual([])
  })

  it("the delete box counts 0 as a score and a blank as none", async () => {
    await open("k2")
    fireEvent.click(rowOf("k2-001").getByRole("button", { name: "ลบ" }))
    const box = within(await screen.findByRole("dialog"))
    expect(box.getByRole("row", { name: "แถวคะแนน 1" })).toBeTruthy()
  })
})

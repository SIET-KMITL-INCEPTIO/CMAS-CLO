import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { StudentResult } from "./dashboard.types.ts"
import { StudentDrawer } from "./StudentDrawer.tsx"

/** FR-117: writing a student's development plan where their CLO results are. */
const api = vi.hoisted(() => ({ student: vi.fn(), savePlan: vi.fn(), deletePlan: vi.fn() }))
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock("./dashboard.api.ts", () => ({ dashboardApi: api }))
vi.mock("sonner", () => ({ toast }))

const clo = (n: number, status: StudentResult["clos"][number]["status"], score: number | null) => ({
  cloId: `c${n}`,
  number: n,
  description: `ข้อ ${n}`,
  score,
  passMark: 60,
  status,
  provisional: false,
  objectives: [],
})
const at = "2026-12-24T03:00:00.000Z"
const result = (remediationPlans: StudentResult["remediationPlans"] = []): StudentResult => ({
  student: { id: "s1", studentCode: "001", name: "หนึ่ง", status: "ENROLLED" },
  gradeScale: "LETTER",
  clos: [clo(1, "AT_RISK", 40), clo(2, "PASS", 80), clo(3, "NOT_EVALUATED", null)],
  activities: [],
  totalScore: 50,
  coursePassed: true,
  passFailResult: null,
  grade: null,
  remediationPlans,
})

function open(canEdit = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <StudentDrawer courseId="k1" studentId="s1" canEdit={canEdit} onClose={() => {}} />
    </QueryClientProvider>,
  )
}
const box = (n: number) =>
  screen.findByLabelText<HTMLTextAreaElement>(`แผนพัฒนาผู้เรียน · CLO ${n}`)
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } })

beforeEach(() => {
  let plans: StudentResult["remediationPlans"] = []
  api.student.mockImplementation(async () => result(plans))
  api.savePlan.mockImplementation(async (_s: string, cloId: string, plan: string) => {
    const saved = { cloId, plan, updatedAt: at }
    plans = [...plans.filter((p) => p.cloId !== cloId), saved]
    return saved
  })
  api.deletePlan.mockImplementation(async (_s: string, cloId: string) => {
    plans = plans.filter((p) => p.cloId !== cloId)
    return { deleted: true }
  })
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe("the development plan box", () => {
  it("is there for a CLO below the pass mark, not for one passed or not scored", async () => {
    open()
    await box(1)
    expect(screen.getAllByRole("textbox")).toHaveLength(1)
  })

  it("is there for a passed CLO that has a plan", async () => {
    api.student.mockResolvedValue(result([{ cloId: "c2", plan: "ฝึกเพิ่ม", updatedAt: at }]))
    open()
    expect((await box(2)).value).toBe("ฝึกเพิ่ม")
    expect(screen.getByText(/แก้ล่าสุด 2026-12-24 10:00/)).toBeTruthy()
  })

  it("saves the trimmed text when the box is left, once, and says so", async () => {
    const { unmount } = open()
    const el = await box(1)
    type(el, "  สอบซ่อม  ")
    expect(api.savePlan).not.toHaveBeenCalled()
    fireEvent.blur(el)
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("บันทึกแผนพัฒนาผู้เรียนแล้ว"))
    expect(api.savePlan).toHaveBeenCalledWith("s1", "c1", "สอบซ่อม")
    await waitFor(() => expect(el.value).toBe("สอบซ่อม"))
    unmount()
    expect(api.savePlan).toHaveBeenCalledTimes(1)
  })

  it("does nothing when the text did not change", async () => {
    open()
    const el = await box(1)
    type(el, "   ")
    fireEvent.blur(el)
    expect(api.savePlan).not.toHaveBeenCalled()
    expect(api.deletePlan).not.toHaveBeenCalled()
  })

  it("deletes the plan when the text is cleared", async () => {
    api.student.mockResolvedValueOnce(result([{ cloId: "c1", plan: "เดิม", updatedAt: at }]))
    open()
    const el = await box(1)
    type(el, "")
    fireEvent.blur(el)
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("ลบแผนพัฒนาผู้เรียนแล้ว"))
    expect(api.deletePlan).toHaveBeenCalledWith("s1", "c1")
    expect(api.savePlan).not.toHaveBeenCalled()
  })

  it("deleting the plan of a passed CLO removes the box and asks once", async () => {
    api.student.mockResolvedValueOnce(result([{ cloId: "c2", plan: "เดิม", updatedAt: at }]))
    open()
    const el = await box(2)
    type(el, "")
    fireEvent.blur(el)
    await waitFor(() => expect(screen.queryByLabelText(/CLO 2/)).toBeNull())
    expect(api.deletePlan).toHaveBeenCalledTimes(1)
  })

  it("saves what was typed when the drawer closes without leaving the box (Esc)", async () => {
    const { unmount } = open()
    type(await box(1), "งานเพิ่ม")
    unmount()
    await waitFor(() => expect(api.savePlan).toHaveBeenCalledWith("s1", "c1", "งานเพิ่ม"))
  })

  it("keeps the text when the save fails, and leaving the box again retries", async () => {
    api.savePlan.mockRejectedValueOnce(new Error("offline"))
    open()
    const el = await box(1)
    type(el, "สอบซ่อม")
    fireEvent.blur(el)
    await waitFor(() => expect(screen.getByText(/บันทึกเมื่อออกจากช่อง/)).toBeTruthy())
    await waitFor(() => expect(api.savePlan).toHaveBeenCalledTimes(1))
    expect(el.value).toBe("สอบซ่อม")
    await waitFor(() => {
      fireEvent.blur(el)
      expect(api.savePlan).toHaveBeenCalledTimes(2)
    })
  })

  it("sends a second edit made while the first is still being saved", async () => {
    let answer: (saved: unknown) => void = () => {}
    api.savePlan.mockImplementationOnce(() => new Promise((r) => (answer = r)))
    open()
    const el = await box(1)
    type(el, "หนึ่ง")
    fireEvent.blur(el)
    await waitFor(() => expect(api.savePlan).toHaveBeenCalledTimes(1))
    type(el, "สอง")
    fireEvent.blur(el)
    answer({ cloId: "c1", plan: "หนึ่ง", updatedAt: at })
    await waitFor(() => expect(api.savePlan).toHaveBeenLastCalledWith("s1", "c1", "สอง"))
    await waitFor(() => expect(el.value).toBe("สอง"))
  })

  it("without student.write (ADMIN) the plan is text, and nothing is asked for", async () => {
    api.student.mockResolvedValue(result([{ cloId: "c1", plan: "สอบซ่อม", updatedAt: at }]))
    open(false)
    expect(await screen.findByText("แผนพัฒนาผู้เรียน: สอบซ่อม")).toBeTruthy()
    expect(screen.queryByRole("textbox")).toBeNull()
  })
})

/** FR-85/86: the student's own result, each missing value told apart from 0. */
describe("the student's result", () => {
  const show = (over: Partial<StudentResult>) => {
    api.student.mockResolvedValue({ ...result(), ...over })
    open()
  }

  it.each([
    [null, "ยังประเมินไม่ครบ"],
    [true, "ผ่านรายวิชา"],
    [false, "ไม่ผ่านรายวิชา"],
  ])("coursePassed %s reads %s", async (coursePassed, label) => {
    show({ coursePassed })
    expect(await screen.findByText(label)).toBeTruthy()
    const others = ["ยังประเมินไม่ครบ", "ผ่านรายวิชา", "ไม่ผ่านรายวิชา"].filter((x) => x !== label)
    for (const other of others) expect(screen.queryByText(other)).toBeNull()
  })

  it.each([
    [0, "คะแนนรวม 0%"],
    [null, "คะแนนรวม —"],
  ])("a total of %s reads %s", async (totalScore, text) => {
    show({ totalScore })
    expect(await screen.findByText(text)).toBeTruthy()
  })

  it("keeps an activity scored 0, excused and not scored apart", async () => {
    const activity = (
      name: string,
      status: StudentResult["activities"][number]["status"],
      score: number | null,
    ) => ({ activityId: name, name, weight: 30, maxScore: 20, score, percent: score, status })
    show({
      activities: [
        activity("สอบ", "SCORED", 0),
        activity("แล็บ", "EXCUSED", null),
        activity("งาน", "MISSING", null),
      ],
    })
    const cells = (name: string) =>
      within(screen.getByText(name).closest("tr")!)
        .getAllByRole("cell")
        .slice(1)
        .map((c) => c.textContent)
    await screen.findByText("สอบ")
    expect(cells("สอบ")).toEqual(["0 / 20", "0"])
    expect(cells("แล็บ")).toEqual(["ยกเว้น", "—"])
    expect(cells("งาน")).toEqual(["ยังไม่มีคะแนน", "—"])
  })

  it("a PASS_FAIL course shows S or U, never a letter grade (CR-06)", async () => {
    show({ gradeScale: "PASS_FAIL", passFailResult: "S", grade: "A" })
    expect(await screen.findByText("S")).toBeTruthy()
    expect(screen.queryByText(/เกรด/)).toBeNull()
  })

  it("a letter-grade course shows the grade", async () => {
    show({ grade: "B+" })
    expect(await screen.findByText("เกรด B+")).toBeTruthy()
  })
})

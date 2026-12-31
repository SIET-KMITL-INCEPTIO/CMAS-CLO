import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "../../lib/apiClient.ts"
import type { Grading, GradingStudent } from "./grading.types.ts"
import { OverrideGrade } from "./OverrideGrade.tsx"

/** Changing one student's issued grade (FR-95): never without a reason. */
const api = vi.hoisted(() => ({ override: vi.fn(), clearOverride: vi.fn() }))
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }))
vi.mock("./grading.api.ts", () => ({ gradingApi: api }))
vi.mock("sonner", () => ({ toast }))

const student: GradingStudent = {
  studentId: "s1",
  studentCode: "6601",
  name: "สมชาย",
  status: "ENROLLED",
  totalPercent: 62,
  complete: true,
  tScore: null,
  derivedGrade: "D",
  issuedGrade: "D",
  overrideReason: null,
}
const grading: Grading = {
  gradeScale: "LETTER",
  gradeMethod: "CRITERION_REFERENCED",
  passCriteria: 50,
  passCriteriaSource: "LADDER",
  bands: [
    { grade: "A", minValue: 80, maxValue: 100, count: 0, isPassFloor: false, isFail: false },
    { grade: "D", minValue: 50, maxValue: 80, count: 1, isPassFloor: true, isFail: false },
    { grade: "F", minValue: 0, maxValue: 50, count: 0, isPassFloor: false, isFail: true },
  ],
  frozen: true,
  students: [student],
  stats: { n: 1, mean: 62, sd: null },
  meta: { warnings: [] },
}
const overridden = { ...student, issuedGrade: "A", overrideReason: "อุทธรณ์" }

beforeEach(() => {
  api.override.mockResolvedValue({})
  api.clearOverride.mockResolvedValue({})
})
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

function show(s: GradingStudent = student, over: Partial<Grading> = {}) {
  const onClose = vi.fn()
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <OverrideGrade grading={{ ...grading, ...over }} student={s} onClose={onClose} />
    </QueryClientProvider>,
  )
  return { ...view, onClose }
}
const gradeBox = () => screen.getByLabelText<HTMLSelectElement>("เกรดที่จะออกจริง")
const reasonBox = () => screen.getByLabelText<HTMLTextAreaElement>(/^เหตุผลการปรับ/)
const typeReason = (value: string) => fireEvent.change(reasonBox(), { target: { value } })
const saveButton = () =>
  screen.getByRole<HTMLButtonElement>("button", { name: "บันทึกการปรับเกรด" })
const save = () => fireEvent.click(saveButton())
const undoButton = () => screen.queryByRole("button", { name: "ยกเลิกการปรับ" })

describe("OverrideGrade", () => {
  it.each(["", "   "])("a reason of %j is an error and nothing is sent", async (reason) => {
    const { onClose } = show()
    typeReason(reason)
    save()
    expect(screen.getByText("ต้องใส่เหตุผลการปรับเกรด")).toBeTruthy()
    // A write would go out on a later tick.
    await new Promise((r) => setTimeout(r, 20))
    expect(api.override).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it("sends the grade and the reason trimmed, then closes", async () => {
    const { onClose } = show()
    fireEvent.change(gradeBox(), { target: { value: "A" } })
    typeReason("  อุทธรณ์ ")
    save()
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(api.override.mock.calls).toEqual([["s1", { grade: "A", reason: "อุทธรณ์" }]])
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("บันทึกการปรับเกรดแล้ว"))
  })

  it("an S/U course offers S and U only (FR-92)", () => {
    show({ ...student, issuedGrade: "U", derivedGrade: "U" }, { gradeScale: "PASS_FAIL" })
    expect([...gradeBox().options].map((o) => o.value)).toEqual(["S", "U"])
    expect(gradeBox().value).toBe("U")
  })

  it("opens on the issued grade and its reason, not on the grade of the scores", () => {
    show(overridden)
    expect(gradeBox().value).toBe("A")
    expect(reasonBox().value).toBe("อุทธรณ์")
  })

  it("an override can be cancelled; without one there is no such button", async () => {
    show()
    expect(undoButton()).toBeNull()
    cleanup()
    const { onClose } = show(overridden)
    fireEvent.click(undoButton()!)
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(api.clearOverride.mock.calls).toEqual([["s1"]])
    expect(api.override).not.toHaveBeenCalled()
  })

  it("shows the server's refusal, stays open and can be sent again", async () => {
    api.override.mockRejectedValueOnce(new ApiError(422, "นักศึกษาถอนรายวิชาแล้ว"))
    const { onClose } = show()
    typeReason("อุทธรณ์")
    save()
    expect(await screen.findByText("นักศึกษาถอนรายวิชาแล้ว")).toBeTruthy()
    expect(onClose).not.toHaveBeenCalled()
    await waitFor(() => expect(saveButton().disabled).toBe(false))
    save()
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
  })

  it("a double click cancels the override once: the second would be refused", async () => {
    api.clearOverride
      .mockResolvedValueOnce({})
      .mockRejectedValue(new ApiError(404, "นักศึกษาคนนี้ไม่มีการปรับเกรด"))
    const { onClose } = show(overridden)
    fireEvent.click(undoButton()!)
    fireEvent.click(undoButton()!)
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(api.clearOverride).toHaveBeenCalledOnce()
  })

  it("a double click saves once", async () => {
    const { onClose } = show()
    typeReason("อุทธรณ์")
    save()
    save()
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(api.override).toHaveBeenCalledOnce()
  })

  it.each([
    ["saving", student, () => save(), api.override],
    ["cancelling", overridden, () => fireEvent.click(undoButton()!), api.clearOverride],
  ])("a refusal of %s is told after the dialog was dismissed", async (_, s, act, call) => {
    let fail: (e: Error) => void = () => {}
    call.mockImplementation(() => new Promise((_ok, reject) => (fail = reject)))
    const { unmount } = show(s)
    typeReason("อุทธรณ์")
    act()
    await waitFor(() => expect(call).toHaveBeenCalled())
    unmount()
    fail(new ApiError(500, "ระบบขัดข้อง"))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("ระบบขัดข้อง"))
  })
})

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "../../lib/apiClient.ts"
import { BandForm } from "./BandForm.tsx"
import type { Band, Grading } from "./grading.types.ts"

const api = vi.hoisted(() => ({ saveBands: vi.fn() }))
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }))
vi.mock("./grading.api.ts", () => ({ gradingApi: api }))
vi.mock("sonner", () => ({ toast }))

const grading: Grading = {
  gradeScale: "LETTER",
  gradeMethod: "CRITERION_REFERENCED",
  passCriteria: 50,
  passCriteriaSource: "LADDER",
  bands: [
    { grade: "A", minValue: 80, maxValue: 100, count: 3, isPassFloor: false, isFail: false },
    { grade: "D", minValue: 50, maxValue: 80, count: 1, isPassFloor: true, isFail: false },
    { grade: "F", minValue: 0, maxValue: 50, count: 0, isPassFloor: false, isFail: true },
  ],
  frozen: false,
  students: [],
  stats: { n: 0, mean: null, sd: null },
  meta: { warnings: [] },
}

beforeEach(() => {
  api.saveBands.mockResolvedValue({})
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

function open(band: Band | null, over: Partial<Grading> = {}) {
  const onClose = vi.fn()
  render(
    <QueryClientProvider client={new QueryClient()}>
      <BandForm courseId="k1" grading={{ ...grading, ...over }} band={band} onClose={onClose} />
    </QueryClientProvider>,
  )
  return onClose
}
const gradeBox = () => screen.getByLabelText<HTMLInputElement>(/^เกรด/)
const minBox = () => screen.getByLabelText<HTMLInputElement>(/^คะแนนต่ำสุดของเกรดนี้/)
const fill = (grade: string, min: string) => {
  fireEvent.change(gradeBox(), { target: { value: grade } })
  fireEvent.change(minBox(), { target: { value: min } })
}
const save = () => fireEvent.click(screen.getByText("บันทึก"))

describe("BandForm", () => {
  it("adding a band sends the whole ladder, highest first (FR-91)", async () => {
    const onClose = open(null)
    fill(" B ", "70")
    save()
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(api.saveBands.mock.calls).toEqual([
      [
        "k1",
        {
          bands: [
            { grade: "A", minValue: 80 },
            { grade: "B", minValue: 70 },
            { grade: "D", minValue: 50 },
            { grade: "F", minValue: 0 },
          ],
        },
      ],
    ])
  })

  it("editing a band replaces it and keeps the others", async () => {
    open({ grade: "D", minValue: 50 })
    fill("D+", "55.5")
    save()
    await waitFor(() => expect(api.saveBands).toHaveBeenCalledTimes(1))
    expect(api.saveBands).toHaveBeenCalledWith("k1", {
      bands: [
        { grade: "A", minValue: 80 },
        { grade: "D+", minValue: 55.5 },
        { grade: "F", minValue: 0 },
      ],
    })
  })

  it.each(["", "  ", "abc", "-1"])("a minimum of %j is an error, not 0", async (min) => {
    // No band at 0 yet, so a blank read as 0 would pass every other check.
    open(null, { bands: grading.bands.slice(0, 2) })
    fill("F", min)
    save()
    expect(await screen.findByText("คะแนนเริ่มต้องเป็นตัวเลข 0 ขึ้นไป")).toBeTruthy()
    expect(api.saveBands).not.toHaveBeenCalled()
  })

  it.each([
    ["B", "80", "คะแนนเริ่มของเกรดซ้ำกัน"],
    ["A", "70", "ชื่อเกรดซ้ำกัน"],
    ["A+", "101", "ขั้นอิงเกณฑ์เป็นร้อยละ — คะแนนเริ่มต้องไม่เกิน 100"],
    [" ", "70", "กรอกชื่อเกรด"],
    ["ABCDE", "70", "ชื่อเกรดยาวเกิน 4 ตัวอักษร"],
  ])("refuses grade %j from %s", async (grade, min, message) => {
    open(null)
    fill(grade, min)
    save()
    expect(await screen.findByText(message)).toBeTruthy()
    expect(api.saveBands).not.toHaveBeenCalled()
  })

  it("the band at 0 can be renamed but its score is locked (CR-09)", async () => {
    open({ grade: "F", minValue: 0 })
    expect(minBox().disabled).toBe(true)
    fireEvent.change(gradeBox(), { target: { value: "E" } })
    save()
    await waitFor(() => expect(api.saveBands).toHaveBeenCalledTimes(1))
    expect(api.saveBands).toHaveBeenCalledWith("k1", {
      bands: [
        { grade: "A", minValue: 80 },
        { grade: "D", minValue: 50 },
        { grade: "E", minValue: 0 },
      ],
    })
  })

  it("a server refusal is shown and the form stays open", async () => {
    api.saveBands.mockRejectedValueOnce(new ApiError(422, "บันทึกขั้นนี้ไม่ได้"))
    const onClose = open(null)
    fill("B", "70")
    save()
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("บันทึกขั้นนี้ไม่ได้"))
    expect(onClose).not.toHaveBeenCalled()
    expect(toast.success).not.toHaveBeenCalled()
    expect(minBox().value).toBe("70")
  })
})

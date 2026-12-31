import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "../../lib/apiClient.ts"
import { METHOD_TH, SCALE_TH } from "../courses/courseView.ts"
import type { Grading } from "./grading.types.ts"
import { GradingSettings } from "./GradingSettings.tsx"

const api = vi.hoisted(() => ({ saveBands: vi.fn() }))
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }))
vi.mock("./grading.api.ts", () => ({ gradingApi: api }))
vi.mock("sonner", () => ({ toast }))

/** A ladder the instructor has moved, so a reset to the default one would show. */
const grading: Grading = {
  gradeScale: "LETTER",
  gradeMethod: "CRITERION_REFERENCED",
  passCriteria: 45,
  passCriteriaSource: "LADDER",
  bands: [
    { grade: "A", minValue: 85, maxValue: 100, count: 3, isPassFloor: false, isFail: false },
    { grade: "D", minValue: 45, maxValue: 85, count: 1, isPassFloor: true, isFail: false },
    { grade: "F", minValue: 0, maxValue: 45, count: 0, isPassFloor: false, isFail: true },
  ],
  frozen: false,
  students: [],
  stats: { n: 0, mean: null, sd: null },
  meta: { warnings: [] },
}
const kept = [
  { grade: "A", minValue: 85 },
  { grade: "D", minValue: 45 },
  { grade: "F", minValue: 0 },
]

beforeEach(() => {
  api.saveBands.mockResolvedValue({})
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

function open(over: Partial<Grading> = {}) {
  const onClose = vi.fn()
  render(
    <QueryClientProvider client={new QueryClient()}>
      <GradingSettings courseId="k1" grading={{ ...grading, ...over }} onClose={onClose} />
    </QueryClientProvider>,
  )
  return onClose
}
const radio = (label: string) =>
  screen
    .getAllByRole<HTMLInputElement>("radio")
    .find((r) => r.closest("label")?.textContent?.startsWith(label))!
const passBox = () => screen.getByLabelText<HTMLInputElement>(/^เกณฑ์ผ่านรายวิชา/)
const setPass = (value: string) => fireEvent.change(passBox(), { target: { value } })
const save = () => fireEvent.click(screen.getByText("บันทึก"))
const sent = async () => {
  await waitFor(() => expect(api.saveBands).toHaveBeenCalledTimes(1))
  return api.saveBands.mock.calls[0]
}

describe("GradingSettings", () => {
  it("A–F อิงเกณฑ์ with nothing changed keeps the ladder and sends no pass mark", async () => {
    const onClose = open()
    save()
    // toStrictEqual: a passCriteria key, even undefined, would fail.
    expect(await sent()).toStrictEqual([
      "k1",
      { gradeScale: "LETTER", gradeMethod: "CRITERION_REFERENCED", bands: kept },
    ])
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })

  it("switching to S/U makes the pass mark the S band (CR-06)", async () => {
    open()
    fireEvent.click(radio(SCALE_TH.PASS_FAIL))
    setPass("50")
    save()
    expect(await sent()).toEqual([
      "k1",
      {
        gradeScale: "PASS_FAIL",
        gradeMethod: "CRITERION_REFERENCED",
        passCriteria: 50,
        bands: [
          { grade: "S", minValue: 50 },
          { grade: "U", minValue: 0 },
        ],
      },
    ])
  })

  it.each(["", "  ", "101", "-1", "abc"])("a pass mark of %j sends nothing", async (value) => {
    const onClose = open()
    fireEvent.click(radio(SCALE_TH.PASS_FAIL))
    setPass(value)
    save()
    expect(await screen.findByText("เกณฑ์ผ่านต้องอยู่ระหว่าง 0–100")).toBeTruthy()
    expect(api.saveBands).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it("อิงกลุ่ม then S/U sends อิงเกณฑ์, and อิงกลุ่ม is off (FR-92)", async () => {
    open()
    fireEvent.click(radio(METHOD_TH.NORM_REFERENCED))
    fireEvent.click(radio(SCALE_TH.PASS_FAIL))
    expect(radio(METHOD_TH.NORM_REFERENCED).disabled).toBe(true)
    expect(radio(METHOD_TH.CRITERION_REFERENCED).checked).toBe(true)
    save()
    expect((await sent())?.[1]).toMatchObject({
      gradeScale: "PASS_FAIL",
      gradeMethod: "CRITERION_REFERENCED",
    })
  })

  it("an อิงกลุ่ม course can change its pass mark without losing its ladder", async () => {
    open({ gradeMethod: "NORM_REFERENCED", passCriteriaSource: "MANUAL" })
    setPass("55")
    save()
    expect(await sent()).toEqual([
      "k1",
      { gradeScale: "LETTER", gradeMethod: "NORM_REFERENCED", passCriteria: 55, bands: kept },
    ])
  })

  it("a server refusal is shown and the settings stay open", async () => {
    api.saveBands.mockRejectedValueOnce(new ApiError(422, "ยกเลิกการตรึงก่อน"))
    const onClose = open()
    save()
    expect(await screen.findByText("ยกเลิกการตรึงก่อน")).toBeTruthy()
    expect(onClose).not.toHaveBeenCalled()
  })
})

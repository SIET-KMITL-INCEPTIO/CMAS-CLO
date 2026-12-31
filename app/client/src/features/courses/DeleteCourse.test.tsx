import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { ApiError } from "../../lib/apiClient.ts"
import type { Course, CourseImpact } from "./course.types.ts"
import { DeleteCourse } from "./DeleteCourse.tsx"

/** Deleting a course: the reader sees what goes, then types the phrase (FR-26, J3). */
const api = vi.hoisted(() => ({ impact: vi.fn(), remove: vi.fn() }))
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock("./courses.api.ts", () => ({ coursesApi: api }))
vi.mock("sonner", () => ({ toast }))

const course = { id: "k1", code: "03376001", section: "01", semester: 1, year: 2569 } as Course
const PHRASE = "03376001-sec01-1-2569-delete"
const none: CourseImpact = {
  clos: 0,
  objectives: 0,
  activities: 0,
  criteria: 0,
  students: 0,
  scores: 0,
  uploadLogs: 0,
  remediationPlans: 0,
}

beforeEach(() => {
  api.impact.mockResolvedValue({ ...none, students: 42 })
  api.remove.mockResolvedValue({ deleted: true })
})
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

function show() {
  const onDeleted = vi.fn()
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <DeleteCourse course={course} onClose={vi.fn()} onDeleted={onDeleted} />
    </QueryClientProvider>,
  )
  return onDeleted
}
const box = () => screen.getByRole<HTMLInputElement>("textbox")
const type = (value: string) => fireEvent.change(box(), { target: { value } })
const enter = () => fireEvent.submit(box().closest("form")!)
const button = () => screen.getByRole<HTMLButtonElement>("button", { name: "ลบรายวิชา" })
/** Lets a request that should not have been sent reach the API. */
const settle = () => new Promise((r) => setTimeout(r, 0))

it("says when the count failed, blocks the delete, and wakes up after a retry", async () => {
  api.impact.mockRejectedValueOnce(new ApiError(500, "ระบบขัดข้อง"))
  const onDeleted = show()
  type(PHRASE)
  expect((await screen.findByRole("alert")).textContent).toContain("ระบบขัดข้อง")
  expect(button().disabled).toBe(true)
  enter()
  await settle()
  expect(api.remove).not.toHaveBeenCalled()

  fireEvent.click(screen.getByRole("button", { name: "ลองใหม่" }))
  expect(await screen.findByText("42")).toBeTruthy()
  expect(screen.queryByRole("alert")).toBeNull()
  fireEvent.click(button())
  await waitFor(() => expect(onDeleted).toHaveBeenCalledWith(course))
})

it("does not delete on a wrong phrase, by button or by Enter", async () => {
  show()
  await screen.findByText("42")
  type("03376001-sec02-1-2569-delete")
  expect(button().disabled).toBe(true)
  enter()
  await settle()
  expect(api.remove).not.toHaveBeenCalled()
})

it("accepts the phrase with spaces around it", async () => {
  const onDeleted = show()
  await screen.findByText("42")
  type(`  ${PHRASE} `)
  expect(button().disabled).toBe(false)
  enter()
  await waitFor(() => expect(onDeleted).toHaveBeenCalledOnce())
  expect(api.remove).toHaveBeenCalledWith("k1")
})

it("says nothing else is tied to the course when every count is zero", async () => {
  api.impact.mockResolvedValue(none)
  show()
  expect(await screen.findByText(/ยังไม่มีข้อมูลอื่นผูกอยู่/)).toBeTruthy()
})

it("keeps the dialog and says why when the server refuses the delete", async () => {
  api.remove.mockRejectedValue(new ApiError(500, "ระบบขัดข้อง"))
  const onDeleted = show()
  await screen.findByText("42")
  type(PHRASE)
  fireEvent.click(button())
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith("ระบบขัดข้อง"))
  expect(onDeleted).not.toHaveBeenCalled()
})

it("sends one delete for a double Enter, and can try again after a failure", async () => {
  api.remove.mockRejectedValueOnce(new ApiError(500, "ระบบขัดข้อง"))
  const onDeleted = show()
  await screen.findByText("42")
  type(PHRASE)
  // Both before React renders again, as two quick key presses arrive.
  act(() => {
    enter()
    enter()
  })
  await waitFor(() => expect(toast.error).toHaveBeenCalled())
  expect(api.remove).toHaveBeenCalledOnce()

  enter()
  await waitFor(() => expect(onDeleted).toHaveBeenCalledOnce())
})

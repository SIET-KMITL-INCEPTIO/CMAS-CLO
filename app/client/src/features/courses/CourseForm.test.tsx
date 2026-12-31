import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "../../lib/apiClient.ts"
import type { Role } from "../../types/user.types.ts"
import { useAuthStore } from "../auth/useAuthStore.ts"
import type { Course } from "./course.types.ts"
import { CourseForm } from "./CourseForm.tsx"

/** The course form as its reader uses it; only the API and the toasts are stand-ins. */
const api = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  addInstructor: vi.fn(),
  removeInstructor: vi.fn(),
  searchInstructors: vi.fn(),
}))
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock("./courses.api.ts", () => ({ coursesApi: api }))
vi.mock("sonner", () => ({ toast }))

// The server's own messages (course.repository.ts, error-handler.middleware.ts).
const DUPLICATE = "รหัสวิชานี้มีอยู่แล้วในภาคเรียนนี้"
const ON_COURSE = "ผู้สอนคนนี้อยู่ในรายวิชาแล้ว"
const TAKEN = "ข้อมูลนี้มีอยู่แล้ว"

const course: Course = {
  id: "k1",
  code: "03376001",
  name: "ฐานข้อมูล",
  nameEn: null,
  semester: 1,
  year: 2569,
  section: "01",
  credits: "3.0",
  lectureHours: "2.0",
  practiceHours: "2.0",
  selfStudyHours: "5.0",
  gradeScale: "LETTER",
  gradeMethod: "CRITERION_REFERENCED",
  weightMode: "MANUAL",
  passCriteria: 50,
  cloPassMark: 60,
  classTarget: 70,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  counts: { clos: 0, activities: 0, students: 0 },
  instructors: [
    { userId: "u1", name: "สมชาย" },
    { userId: "u2", name: "สมหญิง" },
  ],
}

const signIn = (role: Role) =>
  useAuthStore.setState({
    me: { id: "u1", email: "u1@x.test", name: "สมชาย", role, status: "ACTIVE", courseCount: 1 },
  })

beforeEach(() => {
  signIn("INSTRUCTOR")
  api.create.mockResolvedValue({ ...course, id: "new" })
  api.update.mockResolvedValue(course)
  api.addInstructor.mockResolvedValue({})
  api.removeInstructor.mockResolvedValue({})
  api.searchInstructors.mockResolvedValue([{ id: "u3", name: "สมศรี", email: "u3@x.test" }])
})
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
  useAuthStore.setState({ me: null })
})

function show(existing: Course | null) {
  const onClose = vi.fn()
  const onCreated = vi.fn()
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CourseForm
        course={existing}
        term={{ semester: 1, year: 2569 }}
        onClose={onClose}
        onCreated={onCreated}
      />
    </QueryClientProvider>,
  )
  return { onClose, onCreated }
}

const CODE = /^รหัสวิชา/
const NAME = /^ชื่อรายวิชา \(ไทย\)/
const YEAR = /^ปีการศึกษา/
const SEC = /^Sec/
const CREDITS = /^หน่วยกิต/
const SEARCH = "ค้นหาผู้สอน"

const box = (label: RegExp | string) => screen.getByLabelText<HTMLInputElement>(label)
const fill = (label: RegExp | string, value: string) =>
  fireEvent.change(box(label), { target: { value } })
const errorOf = (label: RegExp) => box(label).parentElement!.querySelector(".ferr")?.textContent
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }))
const save = () => press("บันทึกการแก้ไข")
/** jsdom does not submit a form on Enter; a browser does, unless the key was cancelled. */
const enter = (label: RegExp | string) => {
  const el = box(label)
  if (fireEvent.keyDown(el, { key: "Enter" })) fireEvent.submit(el.closest("form")!)
}
const fillNew = () => {
  fill(CODE, "03376001")
  fill(NAME, "ฐานข้อมูล")
}
const addFromSearch = async () => {
  fill(SEARCH, "สมศรี")
  fireEvent.click(await screen.findByRole("button", { name: /สมศรี/ }))
}
/** Lets a request that should not have been sent reach the API. */
const settle = () => new Promise((r) => setTimeout(r, 0))

describe("Enter", () => {
  it("in the instructor search does not create the course", async () => {
    show(null)
    fillNew()
    fill(SEARCH, "สมศรี")
    enter(SEARCH)
    await settle()
    expect(api.create).not.toHaveBeenCalled()
    expect(box(SEARCH).value).toBe("สมศรี")
  })

  it("in the instructor search does not save an edit", async () => {
    const { onClose } = show(course)
    fill(NAME, "ฐานข้อมูล 2")
    enter(SEARCH)
    await settle()
    expect(api.update).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it("in a field still creates the course, with the people picked", async () => {
    const { onCreated } = show(null)
    fillNew()
    await addFromSearch()
    enter(NAME)
    await waitFor(() => expect(onCreated).toHaveBeenCalledOnce())
    expect(api.create).toHaveBeenCalledWith(
      expect.objectContaining({
        code: "03376001",
        name: "ฐานข้อมูล",
        instructors: [{ userId: "u1" }, { userId: "u3" }],
      }),
    )
  })

  it("twice creates one course", async () => {
    api.create
      .mockResolvedValueOnce({ ...course, id: "new" })
      .mockRejectedValue(new ApiError(409, DUPLICATE))
    const { onCreated } = show(null)
    fillNew()
    enter(NAME)
    enter(NAME)
    await waitFor(() => expect(onCreated).toHaveBeenCalledOnce())
    expect(api.create).toHaveBeenCalledOnce()
    expect(errorOf(SEC)).toBeUndefined()
  })

  it("twice saves an edit once", async () => {
    const { onClose } = show(course)
    fill(NAME, "ฐานข้อมูล 2")
    enter(NAME)
    enter(NAME)
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(api.update).toHaveBeenCalledOnce()
  })
})

describe("a refused save", () => {
  it("puts a duplicate course under Sec, and a corrected Sec can be sent", async () => {
    api.create.mockRejectedValueOnce(new ApiError(409, DUPLICATE))
    const { onCreated } = show(null)
    fillNew()
    enter(NAME)
    await waitFor(() => expect(errorOf(SEC)).toBe(DUPLICATE))
    fill(SEC, "02")
    enter(NAME)
    await waitFor(() => expect(onCreated).toHaveBeenCalledOnce())
    expect(api.create).toHaveBeenLastCalledWith(expect.objectContaining({ section: "02" }))
  })

  it("can be tried again after an edit fails", async () => {
    api.update.mockRejectedValueOnce(new ApiError(500, "ระบบขัดข้อง"))
    const { onClose } = show(course)
    fill(NAME, "ฐานข้อมูล 2")
    enter(NAME)
    await screen.findByText("ระบบขัดข้อง")
    enter(NAME)
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
  })

  it.each([ON_COURSE, TAKEN])("shows a 409 that is not about Sec on the form: %s", async (msg) => {
    api.addInstructor.mockRejectedValue(new ApiError(409, msg))
    show(course)
    await addFromSearch()
    save()
    expect(await screen.findByText(msg)).toBeTruthy()
    expect(errorOf(SEC)).toBeUndefined()
  })

  it.each([ON_COURSE, DUPLICATE])("shows ADMIN, who has no Sec box, the 409: %s", async (msg) => {
    signIn("ADMIN")
    api.addInstructor.mockRejectedValue(new ApiError(409, msg))
    show(course)
    expect(screen.queryByLabelText(SEC)).toBeNull()
    await addFromSearch()
    save()
    expect(await screen.findByText(msg)).toBeTruthy()
  })
})

describe("what is checked and sent", () => {
  it.each([
    [YEAR, "2499", "ปี พ.ศ. 2500–2600"],
    [SEC, "00", "ตัวเลข 2 หลัก เช่น 01"],
    [CREDITS, "1.25", "ทศนิยมได้ 1 ตำแหน่ง"],
  ])("%s = %s is stopped under its field", async (label, value, message) => {
    show(null)
    fillNew()
    fill(label, value)
    press("สร้างรายวิชา")
    expect(errorOf(label)).toBe(message)
    await settle()
    expect(api.create).not.toHaveBeenCalled()
  })

  it("sends only the name when only the name changed", async () => {
    const { onClose } = show(course)
    fill(NAME, "ฐานข้อมูล 2")
    save()
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(api.update).toHaveBeenCalledWith("k1", { name: "ฐานข้อมูล 2" })
    expect(api.addInstructor).not.toHaveBeenCalled()
    expect(api.removeInstructor).not.toHaveBeenCalled()
  })

  it("ADMIN removing an instructor sends that removal and no settings", async () => {
    signIn("ADMIN")
    const { onClose } = show(course)
    press("เอา สมหญิง ออก")
    save()
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(api.removeInstructor.mock.calls).toEqual([["k1", "u2"]])
    expect(api.update).not.toHaveBeenCalled()
    expect(api.addInstructor).not.toHaveBeenCalled()
  })

  it("offers an instructor no way to remove themselves", () => {
    show(course)
    expect(screen.queryByRole("button", { name: "เอา สมชาย ออก" })).toBeNull()
    expect(screen.getByRole("button", { name: "เอา สมหญิง ออก" })).toBeTruthy()
  })
})

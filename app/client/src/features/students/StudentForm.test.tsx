import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError, NETWORK_MESSAGE } from "../../lib/apiClient.ts"
import { StudentForm } from "./StudentForm.tsx"

const api = vi.hoisted(() => ({ post: vi.fn(), patch: vi.fn() }))
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }))
vi.mock("../../lib/apiClient.ts", async (real) => ({ ...(await real<object>()), apiClient: api }))
vi.mock("sonner", () => ({ toast }))

beforeEach(() => {
  api.post.mockResolvedValue({})
  api.patch.mockResolvedValue({})
})
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

const old = { id: "s1", studentCode: "66001", name: "หนึ่ง" }
function show(student: typeof old | null = null) {
  const onClose = vi.fn()
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <StudentForm courseId="k1" student={student} onClose={onClose} />
    </QueryClientProvider>,
  )
  return { ...view, onClose }
}
const CODE = /^รหัสนักศึกษา/
const NAME = /^ชื่อ-สกุล/
const box = (label: RegExp) => screen.getByLabelText<HTMLInputElement>(label)
const fill = (code: string, name: string) => {
  fireEvent.change(box(CODE), { target: { value: code } })
  fireEvent.change(box(NAME), { target: { value: name } })
}
const errorOf = (label: RegExp) => box(label).parentElement!.querySelector(".ferr")?.textContent
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }))
const enter = () => fireEvent.submit(box(CODE).closest("form")!)

describe("StudentForm: adding", () => {
  it("sends the code as text, trimmed, and closes", async () => {
    const { onClose } = show()
    fill(" 0066001 ", " หนึ่ง ")
    press("บันทึก")
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(api.post.mock.calls).toEqual([
      ["/courses/k1/students", { studentCode: "0066001", name: "หนึ่ง" }],
    ])
    expect(toast.success).toHaveBeenCalledWith("เพิ่ม 0066001 แล้ว")
  })

  it("บันทึกแล้วเพิ่มต่อ empties the form, goes back to the code, and takes the next one", async () => {
    const { onClose } = show()
    fill("66001", "หนึ่ง")
    press("บันทึกแล้วเพิ่มต่อ")
    await waitFor(() => expect(box(CODE).value).toBe(""))
    expect(box(NAME).value).toBe("")
    expect(document.activeElement).toBe(box(CODE))
    fill("66002", "สอง")
    press("บันทึกแล้วเพิ่มต่อ")
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("เพิ่ม 66002 แล้ว"))
    expect(api.post).toHaveBeenCalledTimes(2)
    expect(onClose).not.toHaveBeenCalled()
  })

  it.each([
    ["", "กรอกรหัสนักศึกษาก่อน"],
    ["1".repeat(21), "รหัสยาวเกิน 20 ตัวอักษร"],
  ])("the code %j is an error until it is changed", (code, message) => {
    show()
    fill(code, "")
    press("บันทึก")
    expect(errorOf(CODE)).toBe(message)
    expect(errorOf(NAME)).toBe("กรอกชื่อ-สกุลก่อน")
    expect(api.post).not.toHaveBeenCalled()
    fill("66001", "หนึ่ง")
    expect(errorOf(CODE)).toBeUndefined()
    expect(errorOf(NAME)).toBeUndefined()
  })

  it("a code of 20 characters is accepted", async () => {
    show()
    fill("1".repeat(20), "หนึ่ง")
    press("บันทึก")
    await waitFor(() => expect(api.post).toHaveBeenCalledOnce())
  })
})

describe("StudentForm: editing", () => {
  it("starts from the student and saves to them, with no เพิ่มต่อ", async () => {
    const { onClose } = show(old)
    expect(box(CODE).value).toBe("66001")
    expect(screen.queryByRole("button", { name: "บันทึกแล้วเพิ่มต่อ" })).toBeNull()
    fill("66001", "หนึ่ง ใหม่")
    press("บันทึก")
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(api.patch.mock.calls).toEqual([
      ["/students/s1", { studentCode: "66001", name: "หนึ่ง ใหม่" }],
    ])
    expect(toast.success).toHaveBeenCalledWith("บันทึกแล้ว")
  })
})

describe("StudentForm: editing, refused or pressed twice", () => {
  it("a code another student has is told under the code, and can be sent again", async () => {
    api.patch.mockRejectedValueOnce(new ApiError(409, "มีรหัสนี้ในรายวิชาแล้ว"))
    const { onClose } = show(old)
    enter()
    await waitFor(() => expect(errorOf(CODE)).toBe("มีรหัสนี้ในรายวิชาแล้ว"))
    expect(onClose).not.toHaveBeenCalled()
    enter()
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
  })

  it("a double Enter saves once", async () => {
    const { onClose } = show(old)
    enter()
    enter()
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(api.patch).toHaveBeenCalledOnce()
  })
})

describe("StudentForm: the server's answer", () => {
  it("a code already in the course (409) is told under the code, keeping what was typed", async () => {
    api.post.mockRejectedValue(new ApiError(409, "มีรหัสนี้ในรายวิชาแล้ว"))
    const { onClose } = show()
    fill("66001", "หนึ่ง")
    press("บันทึกแล้วเพิ่มต่อ")
    await waitFor(() => expect(errorOf(CODE)).toBe("มีรหัสนี้ในรายวิชาแล้ว"))
    expect(box(NAME).value).toBe("หนึ่ง")
    expect(toast.error).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it("a lost connection is told, and the form can be sent again", async () => {
    api.post.mockRejectedValueOnce(new ApiError(0, NETWORK_MESSAGE))
    const { onClose } = show()
    fill("66001", "หนึ่ง")
    enter()
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(NETWORK_MESSAGE))
    enter()
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
  })

  it("a double Enter adds one student and shows no error", async () => {
    api.post
      .mockResolvedValueOnce({})
      .mockRejectedValue(new ApiError(409, "มีรหัสนี้ในรายวิชาแล้ว"))
    const { onClose } = show()
    fill("66001", "หนึ่ง")
    enter()
    enter()
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(api.post).toHaveBeenCalledOnce()
    expect(errorOf(CODE)).toBeUndefined()
  })

  it.each([409, 500])("a %i is told after the form was dismissed", async (status) => {
    let fail: (e: Error) => void = () => {}
    api.post.mockImplementation(() => new Promise((_, reject) => (fail = reject)))
    const { unmount } = show()
    fill("66001", "หนึ่ง")
    press("บันทึก")
    await waitFor(() => expect(api.post).toHaveBeenCalled())
    unmount()
    fail(new ApiError(status, "เพิ่มไม่ได้"))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("เพิ่มไม่ได้"))
  })
})

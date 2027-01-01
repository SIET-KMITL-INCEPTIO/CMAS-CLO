import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError, NETWORK_MESSAGE } from "../../lib/apiClient.ts"
import { NewUserForm } from "./NewUserForm.tsx"

const api = vi.hoisted(() => ({ post: vi.fn() }))
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }))
vi.mock("../../lib/apiClient.ts", async (real) => ({ ...(await real<object>()), apiClient: api }))
vi.mock("sonner", () => ({ toast }))

beforeEach(() => {
  api.post.mockResolvedValue({ name: "สมหญิง ใจดี" })
})
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

function show() {
  const onClose = vi.fn()
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <NewUserForm onClose={onClose} />
    </QueryClientProvider>,
  )
  return { ...view, onClose }
}
const EMAIL = /^อีเมล/
const NAME = /^ชื่อ-สกุล/
const box = (label: RegExp | string) => screen.getByLabelText<HTMLInputElement>(label)
const fill = (label: RegExp | string, value: string) =>
  fireEvent.change(box(label), { target: { value } })
const errorOf = (label: RegExp) => box(label).parentElement!.querySelector(".ferr")?.textContent
const save = () => fireEvent.click(screen.getByRole("button", { name: "เพิ่มบัญชี" }))
const enter = () => fireEvent.submit(box(EMAIL).closest("form")!)
const fillAll = () => {
  fill(EMAIL, " SomYing@KMITL.ac.th ")
  fill(NAME, " สมหญิง ใจดี ")
}

describe("NewUserForm", () => {
  it("sends a trimmed, lower-case email with the chosen role, then closes", async () => {
    const { onClose } = show()
    fillAll()
    fill("บทบาทระบบ", "ADMIN")
    save()
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(api.post.mock.calls).toEqual([
      ["/users", { email: "somying@kmitl.ac.th", name: "สมหญิง ใจดี", role: "ADMIN" }],
    ])
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining("สมหญิง ใจดี"))
  })

  it("a bad email and a blank name are both told, and typing clears each", () => {
    show()
    fill(EMAIL, "somying@kmitl")
    fill(NAME, "  ")
    save()
    expect(errorOf(EMAIL)).toContain("กรอกอีเมลให้ถูกต้อง")
    expect(errorOf(NAME)).toBe("กรอกชื่อ-สกุล")
    expect(api.post).not.toHaveBeenCalled()
    fill(EMAIL, "a@b.co")
    expect(errorOf(EMAIL)).toBeUndefined()
    expect(errorOf(NAME)).toBe("กรอกชื่อ-สกุล")
    fill(NAME, "ก")
    expect(errorOf(NAME)).toBeUndefined()
  })

  it("an email another account has (409) is told under the email", async () => {
    api.post.mockRejectedValue(new ApiError(409, "มีบัญชีที่ใช้อีเมลนี้แล้ว"))
    const { onClose } = show()
    fillAll()
    save()
    await waitFor(() => expect(errorOf(EMAIL)).toBe("มีบัญชีที่ใช้อีเมลนี้แล้ว"))
    expect(toast.error).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it("a lost connection is not blamed on the email, and the form can be sent again", async () => {
    api.post.mockRejectedValueOnce(new ApiError(0, NETWORK_MESSAGE))
    const { onClose } = show()
    fillAll()
    enter()
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(NETWORK_MESSAGE))
    expect(errorOf(EMAIL)).toBeUndefined()
    expect(box(NAME).value).toBe(" สมหญิง ใจดี ")
    enter()
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
  })

  it("a double Enter creates one account", async () => {
    const { onClose } = show()
    fillAll()
    enter()
    enter()
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(api.post).toHaveBeenCalledOnce()
  })

  it.each([409, 500])("a %i is told after the form was dismissed", async (status) => {
    let fail: (e: Error) => void = () => {}
    api.post.mockImplementation(() => new Promise((_, reject) => (fail = reject)))
    const { unmount } = show()
    fillAll()
    save()
    await waitFor(() => expect(api.post).toHaveBeenCalled())
    unmount()
    fail(new ApiError(status, "เพิ่มไม่ได้"))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("เพิ่มไม่ได้"))
  })
})

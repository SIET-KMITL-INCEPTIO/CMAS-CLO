import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "../../lib/apiClient.ts"
import type { User } from "../../types/user.types.ts"
import { UserForm } from "./UserForm.tsx"

const api = vi.hoisted(() => ({ patch: vi.fn() }))
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }))
vi.mock("../../lib/apiClient.ts", async (real) => ({ ...(await real<object>()), apiClient: api }))
vi.mock("sonner", () => ({ toast }))

const user: User = {
  id: "u2",
  email: "somying@kmitl.ac.th",
  name: "สมหญิง",
  role: "INSTRUCTOR",
  isActive: true,
  status: "ACTIVE",
}

beforeEach(() => {
  api.patch.mockResolvedValue(user)
})
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

function show(self = false) {
  const onClose = vi.fn()
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <UserForm user={user} self={self} onClose={onClose} />
    </QueryClientProvider>,
  )
  return { ...view, onClose }
}
const name = () => screen.getByLabelText<HTMLInputElement>(/^ชื่อ-สกุล/)
const role = () => screen.getByLabelText<HTMLSelectElement>("บทบาทระบบ")
const type = (value: string) => fireEvent.change(name(), { target: { value } })
const save = () => fireEvent.click(screen.getByRole("button", { name: "บันทึก" }))
const enter = () => fireEvent.submit(name().closest("form")!)

describe("UserForm", () => {
  it("sends only what changed: the name", async () => {
    const { onClose } = show()
    type(" สมหญิง ใจดี ")
    save()
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(api.patch.mock.calls).toEqual([["/users/u2", { name: "สมหญิง ใจดี" }]])
    expect(toast.success).toHaveBeenCalledWith("บันทึกแล้ว")
  })

  it("sends only what changed: the role", async () => {
    show()
    fireEvent.change(role(), { target: { value: "ADMIN" } })
    save()
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith("/users/u2", { role: "ADMIN" }))
  })

  it("nothing changed: closes without a request", () => {
    const { onClose } = show()
    save()
    expect(onClose).toHaveBeenCalledOnce()
    expect(api.patch).not.toHaveBeenCalled()
  })

  it("a blank name is an error until something is typed", () => {
    show()
    type("  ")
    save()
    expect(screen.getByText("กรอกชื่อ")).toBeTruthy()
    expect(api.patch).not.toHaveBeenCalled()
    type("ก")
    expect(screen.queryByText("กรอกชื่อ")).toBeNull()
  })

  it("your own role is locked, and the form says why", () => {
    show(true)
    expect(role().disabled).toBe(true)
    expect(screen.getByText("เปลี่ยนบทบาทของตัวเองไม่ได้")).toBeTruthy()
  })

  it("a refusal is told, keeps the form open, and can be sent again", async () => {
    api.patch.mockRejectedValueOnce(new ApiError(422, "ต้องมีผู้ดูแลระบบอย่างน้อยหนึ่งคน"))
    const { onClose } = show()
    type("ใหม่")
    enter()
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("ต้องมีผู้ดูแลระบบอย่างน้อยหนึ่งคน"),
    )
    expect(onClose).not.toHaveBeenCalled()
    enter()
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
  })

  it("a double Enter saves once", async () => {
    const { onClose } = show()
    type("ใหม่")
    enter()
    enter()
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(api.patch).toHaveBeenCalledOnce()
  })

  it("a refusal is told after the form was dismissed", async () => {
    let fail: (e: Error) => void = () => {}
    api.patch.mockImplementation(() => new Promise((_, reject) => (fail = reject)))
    const { unmount } = show()
    type("ใหม่")
    save()
    await waitFor(() => expect(api.patch).toHaveBeenCalled())
    unmount()
    fail(new ApiError(422, "บันทึกไม่ได้"))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("บันทึกไม่ได้"))
  })
})

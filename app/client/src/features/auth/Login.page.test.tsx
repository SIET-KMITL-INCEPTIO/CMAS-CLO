import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "../../lib/apiClient.ts"
import type { Me } from "../../types/user.types.ts"
import Login from "./Login.page.tsx"
import { useAuthStore } from "./useAuthStore.ts"

/** Sign-in: Google (FR-08) or a one-time link by email (FR-07). */
const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }))
const toast = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }))
vi.mock("../../lib/apiClient.ts", async (real) => ({
  ...(await real<object>()),
  apiClient: api,
}))
vi.mock("../../lib/app.constants.ts", async (real) => ({
  ...(await real<object>()),
  GOOGLE_CLIENT_ID: "test-client",
}))
vi.mock("sonner", () => ({ toast }))

const ME: Me = {
  id: "u1",
  email: "somchai@example.com",
  name: "สมชาย",
  role: "INSTRUCTOR",
  status: "ACTIVE",
  courseCount: 0,
}

/** What Google's script does after the user picks an account. */
let pickAccount: (response: { credential: string }) => void
const credential = `x.${btoa(JSON.stringify({ email: "guest@example.com" }))}.x`
const google = () => act(async () => pickAccount({ credential }))

const emailBox = () => screen.getByLabelText("อีเมล")
const submit = () => screen.getByRole("button", { name: "ส่งลิงก์เข้าสู่ระบบ" })
const ask = (email: string) => {
  fireEvent.change(emailBox(), { target: { value: email } })
  fireEvent.click(submit())
}

beforeEach(() => {
  api.get.mockReset()
  api.post.mockReset()
  toast.error.mockClear()
  useAuthStore.setState({ status: "out", me: null, accessToken: null })
  window.google = {
    accounts: {
      id: {
        initialize: ({ callback }) => (pickAccount = callback),
        renderButton: () => undefined,
      },
    },
  }
  render(
    <MemoryRouter initialEntries={["/login"]}>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="/" element={<p>หน้าแรก</p>} />
      </Routes>
    </MemoryRouter>,
  )
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  delete window.google
})

describe("Google", () => {
  it("an ACTIVE account starts the session and leaves the page", async () => {
    api.post.mockResolvedValue({ status: "ACTIVE", user: ME, accessToken: "at" })
    api.get.mockResolvedValue(ME)
    await google()
    expect(await screen.findByText("หน้าแรก")).toBeTruthy()
    expect(api.post).toHaveBeenCalledWith("/auth/google", { idToken: credential })
    expect(useAuthStore.getState()).toMatchObject({ status: "in", me: ME, accessToken: "at" })
  })

  it("a PENDING account sees the waiting page and gets no session (FR-08)", async () => {
    api.post.mockResolvedValue({ status: "PENDING", message: "x" })
    await google()
    expect(screen.getByRole("heading", { name: "รอผู้ดูแลระบบอนุมัติ" })).toBeTruthy()
    expect(screen.getByText("guest@example.com")).toBeTruthy()
    expect(api.get).not.toHaveBeenCalled()
    expect(useAuthStore.getState()).toMatchObject({ status: "out", me: null, accessToken: null })
  })

  it("a refused account reads the failed message and stays signed out (FR-03)", async () => {
    api.post.mockRejectedValue(new ApiError(401, "รายละเอียดจากเซิร์ฟเวอร์"))
    await google()
    expect(toast.error).toHaveBeenCalledExactlyOnceWith("เข้าสู่ระบบไม่สำเร็จ")
    expect(submit()).toBeTruthy()
    expect(useAuthStore.getState().status).toBe("out")
  })
})

describe("a link by email (FR-07)", () => {
  it("sends the address trimmed and in lower case", async () => {
    api.post.mockResolvedValue({ message: "x" })
    ask(" A@B.co ")
    expect(await screen.findByText("ตรวจสอบอีเมลของคุณ")).toBeTruthy()
    expect(api.post).toHaveBeenCalledExactlyOnceWith("/auth/email-link", { email: "a@b.co" })
    expect(screen.getByText("a@b.co")).toBeTruthy()
  })

  it("does not send what is not an address", () => {
    ask("abc")
    expect(screen.getByRole("alert").textContent).toBe("กรอกอีเมลให้ถูกต้อง")
    expect(api.post).not.toHaveBeenCalled()
  })

  it("says so when links are asked for too often, and can be tried again", async () => {
    api.post.mockRejectedValue(new ApiError(429, "x"))
    ask("a@b.co")
    expect((await screen.findByRole("alert")).textContent).toMatch("ขอลิงก์บ่อยเกินไป")
    await waitFor(() => expect(submit()).toHaveProperty("disabled", false))
  })

  it("a double click sends one request", async () => {
    let answer: (body: unknown) => void = () => {}
    api.post.mockReturnValue(new Promise((r) => (answer = r)))
    ask("a@b.co")
    const busy = screen.getByRole("button", { name: "กำลังส่ง…" })
    expect(busy).toHaveProperty("disabled", true)
    fireEvent.click(busy)
    await act(async () => answer({ message: "x" }))
    expect(api.post).toHaveBeenCalledTimes(1)
  })

  it("asks again only after 60 seconds, and then waits again", async () => {
    vi.useFakeTimers()
    const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
    const again = () => screen.getByRole("button", { name: /^ส่งลิงก์อีกครั้ง/ })
    api.post.mockResolvedValue({ message: "x" })
    ask("a@b.co")
    await pass(0)
    expect(again().textContent).toMatch("60 วินาที")

    await pass(59_000)
    expect(again()).toHaveProperty("disabled", true)
    fireEvent.click(again())
    expect(api.post).toHaveBeenCalledTimes(1)

    await pass(1_000)
    expect(again()).toHaveProperty("disabled", false)
    fireEvent.click(again())
    await pass(0)
    expect(api.post).toHaveBeenCalledTimes(2)
    expect(api.post).toHaveBeenLastCalledWith("/auth/email-link", { email: "a@b.co" })
    expect(again()).toHaveProperty("disabled", true)
  })
})

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError, NETWORK_MESSAGE } from "../../lib/apiClient.ts"
import type { AuthEvent, UserDetail } from "./users.api.ts"
import { UserDrawer } from "./UserDrawer.tsx"

const api = vi.hoisted(() => ({ get: vi.fn(), getWithMeta: vi.fn() }))
vi.mock("../../lib/apiClient.ts", async (real) => ({ ...(await real<object>()), apiClient: api }))

const detail = (over: Partial<UserDetail> = {}): UserDetail => ({
  id: "u2",
  email: "somying@kmitl.ac.th",
  name: "สมหญิง",
  role: "INSTRUCTOR",
  isActive: true,
  status: "ACTIVE",
  createdAt: "2026-06-01T03:00:00.000Z",
  courses: [{ courseId: "k1", code: "05506001", section: "2", semester: 1, year: 2569 }],
  uploadCount: 4,
  ...over,
})
const event = (n: number, over: Partial<AuthEvent> = {}): AuthEvent => ({
  id: `e${n}`,
  action: "LOGIN",
  actorId: "u2",
  actorName: "สมหญิง",
  at: "2026-06-01T03:00:00.000Z",
  detail: null,
  ...over,
})
const events = (list: AuthEvent[], total = list.length) =>
  api.getWithMeta.mockResolvedValue({ data: list, meta: { total } })

beforeEach(() => {
  api.get.mockResolvedValue(detail())
  events([event(1)])
})
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

function show(userId: string | null = "u2") {
  const onClose = vi.fn()
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        <UserDrawer userId={userId} onClose={onClose} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { onClose }
}
const retry = () => fireEvent.click(screen.getByRole("button", { name: "ลองใหม่" }))

describe("UserDrawer: the account", () => {
  it("is closed and asks for nothing without a user", () => {
    show(null)
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(api.get).not.toHaveBeenCalled()
  })

  it("shows the courses and uploads; a course link closes the drawer", async () => {
    const { onClose } = show()
    const link = await screen.findByRole("link", { name: /05506001/ })
    expect(api.get).toHaveBeenCalledWith("/users/u2")
    expect(link.getAttribute("href")).toBe("/courses/k1")
    expect(screen.getByText(/อัปโหลดไฟล์คะแนน/).textContent).toBe("อัปโหลดไฟล์คะแนน 4 ครั้ง")
    fireEvent.click(link)
    expect(onClose).toHaveBeenCalledOnce()
  })

  it.each([
    [{ status: "PENDING" as const }, "รออนุมัติ"],
    [{ isActive: false }, "ระงับการใช้งาน"],
    [{}, "ใช้งานอยู่"],
  ])("%j reads as %s", async (over, text) => {
    api.get.mockResolvedValue(detail({ ...over, courses: [] }))
    show()
    expect(await screen.findByText(text)).toBeTruthy()
    expect(screen.getByText("ไม่ได้เป็นผู้สอนในรายวิชาใด")).toBeTruthy()
  })

  it("an account that cannot be read says so and can be asked for again", async () => {
    api.get.mockRejectedValueOnce(new ApiError(0, NETWORK_MESSAGE))
    show()
    expect((await screen.findByRole("alert")).textContent).toContain(NETWORK_MESSAGE)
    expect(screen.queryByRole("status")).toBeNull()
    retry()
    expect(await screen.findByRole("link", { name: /05506001/ })).toBeTruthy()
  })
})

describe("UserDrawer: the history", () => {
  it("names who did it only when it was someone else", async () => {
    events([
      event(1, {
        action: "ROLE_SET",
        detail: "INSTRUCTOR -> ADMIN",
        actorId: "u1",
        actorName: "สมชาย",
      }),
      event(2, { action: "DENY", detail: "user.manage" }),
    ])
    show()
    const rows = (await screen.findByText("เปลี่ยนบทบาท")).closest("ul")!.querySelectorAll("li")
    expect(rows[0]!.textContent).toContain("ผู้สอน → ผู้ดูแลระบบ")
    expect(rows[0]!.textContent).toContain("โดย สมชาย")
    expect(rows[1]!.textContent).not.toContain("โดย")
  })

  it("pages of 20, stopping at both ends", async () => {
    api.getWithMeta.mockImplementation(async (path: string) => ({
      data: [
        event(path.includes("page=2") ? 2 : 1, {
          action: path.includes("page=2") ? "REGISTER" : "LOGIN",
        }),
      ],
      meta: { total: 21 },
    }))
    show()
    expect(await screen.findByText("1 / 2")).toBeTruthy()
    const older = () => screen.getByRole<HTMLButtonElement>("button", { name: /เก่ากว่า/ })
    const newer = () => screen.getByRole<HTMLButtonElement>("button", { name: /ใหม่กว่า/ })
    expect(newer().disabled).toBe(true)
    fireEvent.click(older())
    expect(await screen.findByText("สมัครใช้งาน")).toBeTruthy()
    expect(api.getWithMeta).toHaveBeenLastCalledWith("/users/u2/auth-events?page=2&perPage=20")
    expect(older().disabled).toBe(true)
    fireEvent.click(newer())
    expect(await screen.findByText("เข้าสู่ระบบ")).toBeTruthy()
  })

  it("an empty history says so", async () => {
    events([])
    show()
    expect(await screen.findByText("ยังไม่มีประวัติ")).toBeTruthy()
  })

  it("a history that cannot be read is not called empty", async () => {
    api.getWithMeta.mockRejectedValueOnce(new ApiError(500, "ระบบขัดข้อง"))
    show()
    expect((await screen.findByRole("alert")).textContent).toContain("ระบบขัดข้อง")
    expect(screen.queryByText("ยังไม่มีประวัติ")).toBeNull()
    retry()
    await waitFor(() => expect(screen.getByText("เข้าสู่ระบบ")).toBeTruthy())
  })
})

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "../../lib/apiClient.ts"
import type { Role } from "../../types/user.types.ts"
import { useAuthStore } from "../auth/useAuthStore.ts"
import type { ListedUser } from "./users.api.ts"
import Users from "./Users.page.tsx"

/** The accounts page over a stand-in server that keeps the accounts. */
const api = vi.hoisted(() => ({
  get: vi.fn(),
  getWithMeta: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
}))
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }))
vi.mock("../../lib/apiClient.ts", async (real) => ({ ...(await real<object>()), apiClient: api }))
vi.mock("sonner", () => ({ toast }))

const account = (id: string, name: string, over: Partial<ListedUser> = {}): ListedUser => ({
  id,
  name,
  email: `${id}@kmitl.ac.th`,
  role: "INSTRUCTOR",
  isActive: true,
  status: "ACTIVE",
  authProvider: "EMAIL",
  createdAt: "2026-06-01T03:00:00.000Z",
  ...over,
})
let db: ListedUser[]
const change = (id: string, over: Partial<ListedUser>) => {
  db = db.map((u) => (u.id === id ? { ...u, ...over } : u))
}

beforeEach(() => {
  db = [
    account("u1", "กานดา", { role: "ADMIN" }),
    account("u2", "ขจร"),
    account("u3", "คมสัน", { status: "PENDING", authProvider: "GOOGLE" }),
    account("u4", "จันทร์", { isActive: false }),
  ]
  api.get.mockImplementation(async (path: string) =>
    path === "/users"
      ? db
      : { ...db.find((u) => path === `/users/${u.id}`), courses: [], uploadCount: 0 },
  )
  api.getWithMeta.mockResolvedValue({ data: [], meta: { total: 0 } })
  api.patch.mockImplementation(async (path: string, body?: { isActive: boolean }) => {
    const [, , id, what] = path.split("/")
    change(id!, what === "approve" ? { status: "ACTIVE" } : body!)
  })
})
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
  useAuthStore.setState({ me: null })
})

function show(role: Role = "ADMIN") {
  useAuthStore
    .getState()
    .signedIn(
      { id: "u1", email: "u1@kmitl.ac.th", name: "กานดา", role, status: "ACTIVE", courseCount: 1 },
      "token",
    )
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={["/admin/users"]}>
        <Routes>
          <Route path="/admin/users" element={<Users />} />
          <Route path="/courses" element={<p>course list</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}
const open = async () => {
  show()
  await screen.findByRole("table")
}
const names = () =>
  screen
    .getAllByRole("row")
    .slice(1)
    .map((r) => /กานดา|ขจร|คมสัน|จันทร์/.exec(r.textContent)![0])
const row = (name: string) => within(screen.getByText(name).closest("tr")!)
const press = (name: string, button: string) =>
  fireEvent.click(row(name).getByRole("button", { name: button }))
const inDialog = async (button: string) =>
  fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: button }))

describe("Users: who may open it", () => {
  it("sends an instructor to /courses without asking for the account list", () => {
    show("INSTRUCTOR")
    expect(screen.getByText("course list")).toBeTruthy()
    expect(api.get).not.toHaveBeenCalled()
  })

  it("a list that cannot be read is not called empty", async () => {
    api.get.mockRejectedValue(new ApiError(500, "ระบบขัดข้อง"))
    show()
    expect((await screen.findByRole("alert")).textContent).toContain("ระบบขัดข้อง")
    expect(screen.queryByText("ไม่มีผู้ใช้ในกลุ่มนี้")).toBeNull()
  })
})

describe("Users: finding an account", () => {
  it("sorts by Thai name both ways", async () => {
    await open()
    expect(names()).toEqual(["กานดา", "ขจร", "คมสัน", "จันทร์"])
    fireEvent.click(screen.getByTitle("เรียงตามชื่อ"))
    expect(names()).toEqual(["จันทร์", "คมสัน", "ขจร", "กานดา"])
  })

  it.each([
    ["รออนุมัติ 1", ["คมสัน"]],
    ["ผู้สอน 3", ["ขจร", "คมสัน", "จันทร์"]],
    ["ผู้ดูแลระบบ 1", ["กานดา"]],
    ["ระงับ 1", ["จันทร์"]],
  ])("the tab %s shows its group", async (tab, expected) => {
    await open()
    fireEvent.click(screen.getByText(tab))
    expect(names()).toEqual(expected)
  })

  it("searches the email in any case, and says when nothing matches", async () => {
    await open()
    const search = screen.getByLabelText("ค้นหาผู้ใช้")
    fireEvent.change(search, { target: { value: " U2@KMITL " } })
    expect(names()).toEqual(["ขจร"])
    fireEvent.change(search, { target: { value: "ไม่มีคนนี้" } })
    expect(screen.getByText("ไม่พบผู้ใช้ที่ตรงกับคำค้น")).toBeTruthy()
  })

  it("the name and ตรวจสอบ both open the account", async () => {
    await open()
    fireEvent.click(screen.getByText("ขจร"))
    await screen.findByRole("dialog", { name: "ขจร" })
    await inDialog("ปิด")
    expect(screen.queryByRole("dialog")).toBeNull()
    press("ขจร", "ตรวจสอบ")
    expect(await screen.findByRole("dialog", { name: "ขจร" })).toBeTruthy()
  })
})

describe("Users: approve", () => {
  it("approves, and the waiting tab goes away with its last account", async () => {
    await open()
    fireEvent.click(screen.getByText("รออนุมัติ 1"))
    press("คมสัน", "อนุมัติ")
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("อนุมัติ คมสัน แล้ว"))
    expect(api.patch.mock.calls).toEqual([["/users/u3/approve"]])
    await waitFor(() => expect(screen.queryByText(/^รออนุมัติ/)).toBeNull())
    expect(names()).toHaveLength(4)
  })

  it("a refusal is told and the account still waits", async () => {
    api.patch.mockRejectedValue(new ApiError(404, "ไม่พบบัญชี"))
    await open()
    press("คมสัน", "อนุมัติ")
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("ไม่พบบัญชี"))
    expect(row("คมสัน").getByRole("button", { name: "อนุมัติ" })).toBeTruthy()
  })

  it("the button is off while the approval is on its way", async () => {
    api.patch.mockReturnValue(new Promise(() => {}))
    await open()
    press("คมสัน", "อนุมัติ")
    const button = row("คมสัน").getByRole<HTMLButtonElement>("button", { name: "อนุมัติ" })
    await waitFor(() => expect(button.disabled).toBe(true))
    fireEvent.click(button)
    expect(api.patch).toHaveBeenCalledOnce()
  })
})

describe("Users: suspend and switch on", () => {
  it("suspends only after the question is answered", async () => {
    await open()
    press("ขจร", "ระงับการใช้งาน")
    await inDialog("ยกเลิก")
    expect(api.patch).not.toHaveBeenCalled()
    press("ขจร", "ระงับการใช้งาน")
    await inDialog("ระงับการใช้งาน")
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("ระงับการใช้งาน ขจร แล้ว"))
    expect(api.patch.mock.calls).toEqual([["/users/u2/status", { isActive: false }]])
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(await screen.findByText("ระงับ 2")).toBeTruthy()
  })

  it("a refusal keeps the question open", async () => {
    api.patch.mockRejectedValue(new ApiError(422, "ต้องมีผู้ดูแลระบบอย่างน้อยหนึ่งคน"))
    await open()
    press("ขจร", "ระงับการใช้งาน")
    await inDialog("ระงับการใช้งาน")
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("ต้องมีผู้ดูแลระบบอย่างน้อยหนึ่งคน"),
    )
    expect(screen.getByRole("dialog")).toBeTruthy()
  })

  it("switches an account back on without a question", async () => {
    await open()
    press("จันทร์", "เปิดใช้งาน")
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("เปิดใช้งาน จันทร์ แล้ว"))
    expect(api.patch.mock.calls).toEqual([["/users/u4/status", { isActive: true }]])
  })

  it("a refused switch-on is told and can be tried again", async () => {
    api.patch.mockRejectedValueOnce(new ApiError(500, "ระบบขัดข้อง"))
    await open()
    press("จันทร์", "เปิดใช้งาน")
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("ระบบขัดข้อง"))
    press("จันทร์", "เปิดใช้งาน")
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("เปิดใช้งาน จันทร์ แล้ว"))
  })

  it("both buttons are off while the change is on its way", async () => {
    api.patch.mockReturnValue(new Promise(() => {}))
    await open()
    press("ขจร", "ระงับการใช้งาน")
    const confirm = within(await screen.findByRole("dialog")).getByRole<HTMLButtonElement>(
      "button",
      { name: "ระงับการใช้งาน" },
    )
    fireEvent.click(confirm)
    await waitFor(() => expect(confirm.disabled).toBe(true))
    fireEvent.click(confirm)
    const on = row("จันทร์").getByRole<HTMLButtonElement>("button", { name: "เปิดใช้งาน" })
    expect(on.disabled).toBe(true)
    fireEvent.click(on)
    expect(api.patch).toHaveBeenCalledOnce()
  })

  it("you cannot suspend yourself", async () => {
    await open()
    expect(row("กานดา").getByText("(คุณ)")).toBeTruthy()
    expect(row("กานดา").queryByRole("button", { name: "ระงับการใช้งาน" })).toBeNull()
  })
})

describe("Users: the two forms", () => {
  it("+ เพิ่มบัญชี opens the new-account form", async () => {
    await open()
    fireEvent.click(screen.getByRole("button", { name: "+ เพิ่มบัญชี" }))
    await inDialog("ยกเลิก")
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  it("แก้ไข locks the role on your own account only; a waiting account has none", async () => {
    await open()
    const role = () => screen.getByLabelText<HTMLSelectElement>("บทบาทระบบ")
    press("กานดา", "แก้ไข")
    expect(role().disabled).toBe(true)
    await inDialog("ยกเลิก")
    press("ขจร", "แก้ไข")
    expect(role().disabled).toBe(false)
    expect(row("คมสัน").queryByRole("button", { name: "แก้ไข" })).toBeNull()
  })
})

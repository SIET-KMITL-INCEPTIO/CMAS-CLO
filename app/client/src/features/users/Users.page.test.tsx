import { cleanup, render, screen } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, describe, expect, it, vi } from "vitest"
import { useAuthStore } from "../auth/useAuthStore.ts"
import Users from "./Users.page.tsx"

const api = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock("../../lib/apiClient.ts", async (real) => ({
  ...(await real<object>()),
  apiClient: api,
}))

afterEach(cleanup)

describe("Users", () => {
  it("sends an instructor to /courses without asking for the account list", () => {
    useAuthStore.getState().signedIn(
      {
        id: "u1",
        email: "somchai@kmitl.ac.th",
        name: "สมชาย",
        role: "INSTRUCTOR",
        status: "ACTIVE",
        courseCount: 1,
      },
      "token",
    )
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={["/admin/users"]}>
          <Routes>
            <Route path="/admin/users" element={<Users />} />
            <Route path="/courses" element={<p>course list</p>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect(screen.getByText("course list")).toBeTruthy()
    expect(api.get).not.toHaveBeenCalled()
  })
})

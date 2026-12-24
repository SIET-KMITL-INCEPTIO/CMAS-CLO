import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter } from "react-router-dom"
import { afterEach, describe, expect, it, vi } from "vitest"
import { AddinInstall } from "./AddinInstall.tsx"

const api = vi.hoisted(() => ({ release: vi.fn(), downloadAddin: vi.fn(async () => {}) }))
vi.mock("./excel.api.ts", () => ({ excelApi: api }))

const show = (sha256: string | null, courseId = "c1") => {
  api.release.mockResolvedValue({ version: "9.9.9", sha256, platforms: [], workbook: {} })
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <AddinInstall courseId={courseId} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return screen.findByRole("button", { name: "ดาวน์โหลด CMAS.xlam (v9.9.9)" })
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe("install steps", () => {
  it("downloads the add-in and keeps its SHA-256 on the page (FR-75)", async () => {
    fireEvent.click(await show("abc123"))
    await waitFor(() => expect(api.downloadAddin).toHaveBeenCalledTimes(1))
    expect(screen.getByText("abc123")).toBeTruthy()
  })

  it("points to the workbook of the chosen course, which needs no install", async () => {
    await show("abc123")
    expect(screen.getByRole("link").getAttribute("href")).toBe("/courses/c1/roster")
  })

  it("cannot download before a build is published", async () => {
    expect((await show(null)).hasAttribute("disabled")).toBe(true)
    expect(screen.getByText(/ยังไม่เปิดให้ดาวน์โหลด/)).toBeTruthy()
  })
})

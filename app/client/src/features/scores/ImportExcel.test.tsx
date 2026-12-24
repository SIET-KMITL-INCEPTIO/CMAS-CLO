import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "../../lib/apiClient.ts"
import { ImportExcel } from "./ImportExcel.tsx"

const api = vi.hoisted(() => ({ previewImport: vi.fn(), commitImport: vi.fn() }))
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }))
vi.mock("./scores.api.ts", () => ({ scoresApi: api }))
vi.mock("sonner", () => ({ toast }))

const preview = (previewToken: string, ok: number, failed: number) => ({
  previewToken,
  summary: { total: ok + failed, ok, failed },
  rows: [],
  columns: [],
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

async function openAndCheck() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ImportExcel kind="scores" courseId="k1" onClose={() => {}} />
    </QueryClientProvider>,
  )
  fireEvent.change(screen.getByLabelText("เลือกไฟล์ Excel"), {
    target: { files: [new File(["x"], "s.xlsx")] },
  })
  fireEvent.click(screen.getByText("ตรวจไฟล์"))
  fireEvent.click(await screen.findByText("ยืนยันนำเข้า 2 แถว"))
}

describe("confirming an import", () => {
  it("says what changed and checks the file again when the course moved (#175)", async () => {
    api.previewImport
      .mockResolvedValueOnce(preview("t1", 2, 0))
      .mockResolvedValueOnce(preview("t2", 1, 1))
    api.commitImport.mockRejectedValueOnce(new ApiError(409, "7701 Quiz เปลี่ยน"))
    await openAndCheck()
    expect(await screen.findByText("ยืนยันนำเข้า 1 แถว")).toBeTruthy()
    expect(toast.error).toHaveBeenCalledWith("7701 Quiz เปลี่ยน")
    expect(api.previewImport).toHaveBeenCalledTimes(2)
  })

  it("does not check again after any other error", async () => {
    api.previewImport.mockResolvedValueOnce(preview("t1", 2, 0))
    api.commitImport.mockRejectedValueOnce(new ApiError(500, "ล่ม"))
    await openAndCheck()
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("ล่ม"))
    expect(api.previewImport).toHaveBeenCalledTimes(1)
  })
})

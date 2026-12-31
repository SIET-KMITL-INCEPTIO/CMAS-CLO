import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "../../lib/apiClient.ts"
import { CloseActivity } from "./CloseActivity.tsx"

/** Closing an activity (R3): what each choice for the blank cells sends to the server. */
const api = vi.hoisted(() => ({ close: vi.fn() }))
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }))
vi.mock("./scores.api.ts", () => ({ scoresApi: api }))
vi.mock("sonner", () => ({ toast }))

const onClose = vi.fn()
const ui = (client: QueryClient, blanks: number) => (
  <QueryClientProvider client={client}>
    <CloseActivity
      activity={{ id: "a1", name: "Quiz", maxScore: 10, passScore: 5, closedAt: null }}
      blanks={blanks}
      onClose={onClose}
    />
  </QueryClientProvider>
)
const show = (blanks = 2) => {
  const client = new QueryClient()
  const view = render(ui(client, blanks))
  return { ...view, setBlanks: (n: number) => view.rerender(ui(client, n)) }
}
const choice = (label: RegExp) => screen.getByRole("radio", { name: label }) as HTMLInputElement
const typeReason = (value: string) =>
  fireEvent.change(screen.getByPlaceholderText(/ลาป่วย/), { target: { value } })
const submit = () => fireEvent.click(screen.getByRole("button", { name: "ปิดรับคะแนน" }))

beforeEach(() => {
  vi.clearAllMocks()
  api.close.mockReset().mockResolvedValue({})
})
afterEach(cleanup)

describe("CloseActivity", () => {
  it("leaves the blanks as they are unless the teacher chooses otherwise", async () => {
    show()
    expect(choice(/ปล่อยว่างไว้/).checked).toBe(true)
    submit()
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(api.close.mock.calls).toEqual([["a1", { blank: "LATER" }]])
    expect(toast.success).toHaveBeenCalledWith("ปิดรับคะแนน Quiz แล้ว")
  })

  it("does not excuse anyone without a reason, and says so", async () => {
    show()
    fireEvent.click(choice(/ยกเว้น/))
    typeReason("   ")
    submit()
    expect(await screen.findByText("การยกเว้นต้องมีเหตุผล")).toBeTruthy()
    // A write would go out on a later tick.
    await new Promise((r) => setTimeout(r, 20))
    expect(api.close).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it("sends the reason trimmed", async () => {
    show()
    fireEvent.click(choice(/ยกเว้น/))
    typeReason("  ลาป่วย ")
    submit()
    await waitFor(() =>
      expect(api.close).toHaveBeenCalledWith("a1", { blank: "EXCUSED", reason: "ลาป่วย" }),
    )
  })

  it("does not send a reason typed before switching to 0", async () => {
    show()
    fireEvent.click(choice(/ยกเว้น/))
    typeReason("ลาป่วย")
    fireEvent.click(choice(/ให้ 0 คะแนน/))
    submit()
    await waitFor(() => expect(api.close).toHaveBeenCalledTimes(1))
    expect(api.close.mock.calls[0]).toEqual(["a1", { blank: "ZERO" }])
  })

  it("asks nothing when there is no blank", async () => {
    show(0)
    expect(screen.queryAllByRole("radio")).toHaveLength(0)
    submit()
    await waitFor(() => expect(api.close).toHaveBeenCalledWith("a1", { blank: "LATER" }))
  })

  it("forgets the choice when the last blank is filled while the dialog is open", async () => {
    const { setBlanks } = show()
    fireEvent.click(choice(/ยกเว้น/))
    setBlanks(0)
    submit()
    await waitFor(() => expect(api.close).toHaveBeenCalledWith("a1", { blank: "LATER" }))
  })

  it("shows the server's error and stays open", async () => {
    api.close.mockRejectedValue(new ApiError(409, "ปิดไปแล้ว"))
    show()
    submit()
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("ปิดไปแล้ว"))
    expect(onClose).not.toHaveBeenCalled()
  })

  it("still shows the error when the dialog was dismissed before the answer", async () => {
    let fail: (e: Error) => void = () => {}
    api.close.mockImplementation(() => new Promise((_, reject) => (fail = reject)))
    const { unmount } = show()
    submit()
    await waitFor(() => expect(api.close).toHaveBeenCalled())
    unmount()
    fail(new ApiError(409, "ปิดไปแล้ว"))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("ปิดไปแล้ว"))
  })
})

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "../../lib/apiClient.ts"
import type { Clo, Objective } from "./clo.types.ts"
import { ObjectiveForm } from "./ObjectiveForm.tsx"

const api = vi.hoisted(() => ({ createObjective: vi.fn(), updateObjective: vi.fn() }))
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }))
vi.mock("./clos.api.ts", () => ({ closApi: api }))
vi.mock("sonner", () => ({ toast }))

const objective = (cloId: string, number: number): Objective => ({
  id: `${cloId}-o${number}`,
  cloId,
  number,
  description: `จุดประสงค์ ${number}`,
  weight: 20,
  label: `1.${number}`,
  activityCount: 0,
})
const clos = [1, 2, 3].map((n) => ({ id: `c${n}`, number: n, description: `CLO ${n}` }) as Clo)
const objectives: Record<string, Objective[]> = {
  c1: [objective("c1", 1), objective("c1", 2)],
  c2: [objective("c2", 1), objective("c2", 4)],
}

beforeEach(() => {
  api.createObjective.mockResolvedValue({})
  api.updateObjective.mockResolvedValue({})
})
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

function show(editing: Objective | null = null) {
  const onClose = vi.fn()
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <ObjectiveForm
        objective={editing}
        cloId="c1"
        clos={clos}
        objectivesOf={(id) => objectives[id] ?? []}
        onClose={onClose}
      />
    </QueryClientProvider>,
  )
  return { ...view, onClose }
}
const CLO = "อยู่ใต้ CLO"
const NUMBER = /^ข้อที่/
const WEIGHT = /^น้ำหนักใน CLO/
const TEXT = /^จุดประสงค์ \(/
type Label = RegExp | string
const box = (label: Label) => screen.getByLabelText<HTMLInputElement>(label)
const fill = (label: Label, value: string) => fireEvent.change(box(label), { target: { value } })
const errorOf = (label: Label) => box(label).parentElement!.querySelector(".ferr")?.textContent
const save = () => fireEvent.click(screen.getByRole("button", { name: "บันทึก" }))
/** What Enter in a text box does to the form. */
const enter = () => fireEvent.submit(box(NUMBER).closest("form")!)
const fillNew = () => {
  fill(TEXT, " เขียนแผนภาพ ")
  fill(WEIGHT, "60")
}

describe("ObjectiveForm: what is checked before sending", () => {
  it.each(["0", "101"])("a weight of %s is an error", (weight) => {
    show()
    fillNew()
    fill(WEIGHT, weight)
    save()
    expect(errorOf(WEIGHT)).toBe("น้ำหนักใน CLO ต้องมากกว่า 0 และไม่เกิน 100")
    expect(api.createObjective).not.toHaveBeenCalled()
  })

  it("a weight of 100 is accepted", async () => {
    const { onClose } = show()
    fillNew()
    fill(WEIGHT, "100")
    save()
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(api.createObjective.mock.calls).toEqual([
      ["c1", { number: 3, weight: 100, description: "เขียนแผนภาพ" }],
    ])
  })

  it("a number used in the same CLO is an error; the same number in another is not (FR-33)", async () => {
    const { onClose } = show()
    fillNew()
    fill(NUMBER, "2")
    save()
    expect(errorOf(NUMBER)).toBe("มีจุดประสงค์ลำดับนี้อยู่แล้วภายใต้ CLO เดียวกัน")
    expect(api.createObjective).not.toHaveBeenCalled()
    fill(CLO, "c2")
    fill(NUMBER, "2")
    save()
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(api.createObjective).toHaveBeenCalledWith("c2", expect.objectContaining({ number: 2 }))
  })

  it("choosing another CLO suggests that CLO's next number", () => {
    show()
    expect(box(NUMBER).value).toBe("3")
    fill(CLO, "c2")
    expect(box(NUMBER).value).toBe("5")
    fill(CLO, "c3")
    expect(box(NUMBER).value).toBe("1")
  })

  it("an edit keeps its own number and stays under its CLO", async () => {
    const { onClose } = show(objectives.c1![1])
    expect(box(CLO).disabled).toBe(true)
    save()
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(api.updateObjective.mock.calls).toEqual([
      ["c1-o2", { number: 2, weight: 20, description: "จุดประสงค์ 2" }],
    ])
  })
})

describe("ObjectiveForm: the server's answer", () => {
  it("a 409 goes under the number, and the form stays open", async () => {
    api.createObjective.mockRejectedValue(new ApiError(409, "ลำดับซ้ำ"))
    const { onClose } = show()
    fillNew()
    save()
    await waitFor(() => expect(errorOf(NUMBER)).toBe("ลำดับซ้ำ"))
    await Promise.resolve()
    expect(toast.error).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it("a double Enter creates one objective", async () => {
    const { onClose } = show()
    fillNew()
    enter()
    enter()
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(api.createObjective).toHaveBeenCalledOnce()
  })

  it("a refused save can be sent again", async () => {
    api.createObjective.mockRejectedValueOnce(new ApiError(500, "ระบบขัดข้อง"))
    const { onClose } = show()
    fillNew()
    enter()
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("ระบบขัดข้อง"))
    enter()
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(api.createObjective).toHaveBeenCalledTimes(2)
  })

  it.each([409, 500])("a %i is told after the form was dismissed", async (status) => {
    let fail: (e: Error) => void = () => {}
    api.createObjective.mockImplementation(() => new Promise((_, reject) => (fail = reject)))
    const { unmount } = show()
    fillNew()
    save()
    await waitFor(() => expect(api.createObjective).toHaveBeenCalled())
    unmount()
    fail(new ApiError(status, "บันทึกไม่ได้"))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("บันทึกไม่ได้"))
  })
})

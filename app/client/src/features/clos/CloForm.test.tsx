import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "../../lib/apiClient.ts"
import type { Clo } from "./clo.types.ts"
import { CloForm } from "./CloForm.tsx"

const api = vi.hoisted(() => ({ create: vi.fn(), update: vi.fn() }))
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }))
vi.mock("./clos.api.ts", () => ({ closApi: api }))
vi.mock("sonner", () => ({ toast }))

const clo = (number: number, over: Partial<Clo> = {}): Clo => ({
  id: `c${number}`,
  number,
  description: `CLO ข้อ ${number}`,
  weight: 30,
  levelSource: "AUTO",
  bloomLevel: "REMEMBER",
  soloLevel: "SURFACE",
  computedWeight: 0,
  objectiveCount: 0,
  isMeasured: false,
  ...over,
})
const all = [clo(1), clo(2)]

beforeEach(() => {
  api.create.mockResolvedValue(clo(3))
  api.update.mockResolvedValue(clo(1))
})
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

function show(editing: Clo | null = null, list = all) {
  const onClose = vi.fn()
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <CloForm courseId="k1" clo={editing} all={list} onClose={onClose} />
    </QueryClientProvider>,
  )
  return { ...view, onClose }
}
const NUMBER = /^ข้อที่/
const WEIGHT = /^น้ำหนักตามแผน/
const TEXT = /^CLO \(/
const BLOOM = /^ระดับ Bloom \*|^ระดับ Bloom$/
const SOLO = "ระดับ SOLO"
const SOURCE = "ระดับ Bloom / SOLO"
type Label = RegExp | string
const box = (label: Label) => screen.getByLabelText<HTMLInputElement>(label)
const fill = (label: Label, value: string) => fireEvent.change(box(label), { target: { value } })
const errorOf = (label: Label) => box(label).parentElement!.querySelector(".ferr")?.textContent
const save = () => fireEvent.click(screen.getByRole("button", { name: "บันทึก" }))
/** What Enter in a text box does to the form. */
const enter = () => fireEvent.submit(box(NUMBER).closest("form")!)
const fillNew = () => {
  fill(TEXT, " ออกแบบระบบ ")
  fill(WEIGHT, "40")
  fill(BLOOM, "APPLY")
}

describe("CloForm: what is checked before sending", () => {
  it("a number another CLO has is an error (FR-31)", () => {
    show()
    fillNew()
    fill(NUMBER, "2")
    save()
    expect(errorOf(NUMBER)).toBe("มี CLO ลำดับ 2 อยู่แล้วในรายวิชานี้")
    expect(api.create).not.toHaveBeenCalled()
  })

  it.each([
    ["", "กรอกน้ำหนักตามแผนของ CLO นี้ (ที่เหลือ 40%)"],
    ["101", "น้ำหนักตามแผนต้องอยู่ระหว่าง 0–100"],
  ])("a weight of %j is an error", (weight, message) => {
    show()
    fillNew()
    fill(WEIGHT, weight)
    save()
    expect(errorOf(WEIGHT)).toBe(message)
    expect(api.create).not.toHaveBeenCalled()
  })

  it.each(["0", "100"])("a weight of %s is accepted", async (weight) => {
    const { onClose } = show()
    fillNew()
    fill(WEIGHT, weight)
    save()
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(api.create).toHaveBeenCalledWith(
      "k1",
      expect.objectContaining({ weight: Number(weight) }),
    )
  })

  it("a new CLO needs a Bloom level", () => {
    show()
    fillNew()
    fill(BLOOM, "")
    save()
    expect(errorOf(BLOOM)).toBe("เลือกระดับ Bloom")
    expect(api.create).not.toHaveBeenCalled()
  })
})

describe("CloForm: Bloom and SOLO (O3)", () => {
  it("AUTO shows the SOLO level Bloom gives, locked, and does not send it", async () => {
    const { onClose } = show()
    fillNew()
    expect(box(SOLO).value).toBe("DEEP")
    expect(box(SOLO).disabled).toBe(true)
    save()
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(api.create.mock.calls).toEqual([
      [
        "k1",
        {
          number: 3,
          description: "ออกแบบระบบ",
          weight: 40,
          levelSource: "AUTO",
          bloomLevel: "APPLY",
        },
      ],
    ])
  })

  it("MANUAL asks for a SOLO level and sends the one chosen", async () => {
    show()
    fillNew()
    fill(SOURCE, "MANUAL")
    save()
    expect(errorOf(SOLO)).toBe("โหมดกำหนดเองต้องเลือกระดับ SOLO")
    fill(SOLO, "TRANSFER")
    save()
    await waitFor(() =>
      expect(api.create).toHaveBeenCalledWith(
        "k1",
        expect.objectContaining({ bloomLevel: "APPLY", soloLevel: "TRANSFER" }),
      ),
    )
  })

  it("an old CLO without a Bloom level can be saved as it is", async () => {
    const old = clo(1, { bloomLevel: null, soloLevel: null })
    const { onClose } = show(old, [old, clo(2)])
    fill(TEXT, "ข้อความใหม่")
    save()
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(api.update.mock.calls).toEqual([
      ["c1", { number: 1, description: "ข้อความใหม่", weight: 30, levelSource: "AUTO" }],
    ])
  })
})

describe("CloForm: the server's answer", () => {
  it("a 409 goes under the number, and the form stays open", async () => {
    api.create.mockRejectedValue(new ApiError(409, "ลำดับ CLO ซ้ำ"))
    const { onClose } = show()
    fillNew()
    save()
    await waitFor(() => expect(errorOf(NUMBER)).toBe("ลำดับ CLO ซ้ำ"))
    await Promise.resolve()
    expect(toast.error).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it("a double Enter creates one CLO", async () => {
    const { onClose } = show()
    fillNew()
    enter()
    enter()
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(api.create).toHaveBeenCalledOnce()
  })

  it("a refused save can be sent again", async () => {
    api.create.mockRejectedValueOnce(new ApiError(500, "ระบบขัดข้อง"))
    const { onClose } = show()
    fillNew()
    enter()
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("ระบบขัดข้อง"))
    enter()
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(api.create).toHaveBeenCalledTimes(2)
  })

  it.each([409, 500])("a %i is told after the form was dismissed", async (status) => {
    let fail: (e: Error) => void = () => {}
    api.create.mockImplementation(() => new Promise((_, reject) => (fail = reject)))
    const { unmount } = show()
    fillNew()
    save()
    await waitFor(() => expect(api.create).toHaveBeenCalled())
    unmount()
    fail(new ApiError(status, "บันทึกไม่ได้"))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("บันทึกไม่ได้"))
  })
})

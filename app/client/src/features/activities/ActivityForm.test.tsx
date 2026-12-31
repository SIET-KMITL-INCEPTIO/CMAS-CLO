import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "../../lib/apiClient.ts"
import type { Clo } from "../clos/clo.types.ts"
import type { Activity, ActivityListMeta, Criteria } from "./activity.types.ts"
import { ActivityForm } from "./ActivityForm.tsx"

/** The activity form as the teacher uses it; only the API and the toasts are stand-ins. */
const api = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  criteria: vi.fn(),
  replaceCriteria: vi.fn(),
}))
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock("./activities.api.ts", () => ({ activitiesApi: api }))
vi.mock("sonner", () => ({ toast }))

const activity: Activity = {
  id: "a1",
  name: "Quiz 1",
  type: "TEST",
  typeLabel: "",
  assessmentMethod: "EXAM",
  assessmentLabel: "",
  criteriaNote: "",
  weight: 30,
  maxScore: 20,
  passScore: 16,
  passMark: 80,
  order: 0,
  closedAt: null,
  scoredCount: 0,
  studentCount: 0,
}
const meta: ActivityListMeta = {
  totalWeight: 30,
  isWeightComplete: false,
  weightMode: "MANUAL",
  groupWeights: {},
  customTypes: [],
  customMethods: [],
}
const criteria: Criteria = {
  objectives: ["o1", "o2", "o3"].map((id, i) => ({
    id,
    cloId: "c1",
    label: `1.${i + 1}`,
    weight: null,
  })),
  activities: [{ id: "a1", name: "Quiz 1", weight: 30 }],
  cells: [{ activityId: "a1", objectiveId: "o1", weight: 100 }],
}

beforeEach(() => {
  api.create.mockResolvedValue({ ...activity, id: "new" })
  api.update.mockResolvedValue(activity)
  api.criteria.mockResolvedValue(criteria)
  api.replaceCriteria.mockResolvedValue({})
})
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

function show(over: Partial<Parameters<typeof ActivityForm>[0]> = {}) {
  const onClose = vi.fn()
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ActivityForm
        courseId="k1"
        activity={null}
        activities={[activity]}
        meta={meta}
        clos={[{ id: "c1", number: 1 } as Clo]}
        criteria={criteria}
        objectiveText={new Map()}
        onClose={onClose}
        {...over}
      />
    </QueryClientProvider>,
  )
  return onClose
}
const NAME = /^ชื่อกิจกรรม/
const WEIGHT = /^ร้อยละของสัดส่วนคะแนน/
const MAX = /^คะแนนเต็ม/
const PASS = /^คะแนนที่ถือว่าผ่าน/
const TYPE = "ประเภทกิจกรรม"
const METHOD = "วิธีประเมิน"

const box = (label: RegExp | string) => screen.getByLabelText<HTMLInputElement>(label)
const fill = (label: RegExp | string, value: string) =>
  fireEvent.change(box(label), { target: { value } })
const choose = (label: string, option: string) => {
  fireEvent.click(box(label))
  fireEvent.click(screen.getByRole("option", { name: option }))
}
const tick = (i: number) => fireEvent.click(screen.getAllByRole("checkbox")[i]!)
const share = (label: string) => box(`สัดส่วนของ ${label} (%)`).value
const save = () => fireEvent.click(screen.getByRole("button", { name: "บันทึก" }))
/** What Enter in a text box does to the form. */
const enter = () => fireEvent.submit(box(NAME).closest("form")!)
const errorOf = (label: RegExp) => box(label).parentElement!.querySelector(".ferr")?.textContent
const fillNew = () => {
  fill(NAME, "สอบปลายภาค")
  fill(WEIGHT, "40")
  tick(0)
}

describe("ActivityForm: pass score", () => {
  it.each([
    ["20", 10],
    ["33.33", 16.67],
  ])("emptied on edit, out of %s, it is saved as half the full score", async (max, half) => {
    const onClose = show({ activity })
    fill(MAX, max)
    fill(PASS, "")
    save()
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(api.update).toHaveBeenCalledWith("a1", expect.objectContaining({ passScore: half }))
  })

  it("typed, it is saved as typed, 0 included", async () => {
    const onClose = show({ activity })
    fill(PASS, "0")
    save()
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(api.update).toHaveBeenCalledWith("a1", expect.objectContaining({ passScore: 0 }))
  })
})

describe("ActivityForm: saving once", () => {
  it("a double Enter creates one activity", async () => {
    api.create.mockReturnValue(new Promise(() => undefined))
    show()
    fillNew()
    enter()
    enter()
    await waitFor(() =>
      expect(screen.getByRole<HTMLButtonElement>("button", { name: "บันทึก" }).disabled).toBe(true),
    )
    enter()
    await Promise.resolve()
    expect(api.create).toHaveBeenCalledOnce()
  })

  it("a refused save can be sent again", async () => {
    api.create.mockRejectedValueOnce(new ApiError(500, "ระบบขัดข้อง"))
    const onClose = show()
    fillNew()
    enter()
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("ระบบขัดข้อง"))
    enter()
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(api.create).toHaveBeenCalledTimes(2)
  })
})

describe("ActivityForm: defaults that follow the type", () => {
  it("sets the method and the full score", () => {
    show()
    choose(TYPE, "ปฏิบัติการ (Lab)")
    expect(box(METHOD).value).toBe("รูบริก (Rubric)")
    expect(box(MAX).value).toBe("50")
  })

  it("leaves both alone once the user has set them", () => {
    show()
    choose(METHOD, "สังเกตพฤติกรรม")
    fill(MAX, "15")
    choose(TYPE, "ปฏิบัติการ (Lab)")
    expect(box(METHOD).value).toBe("สังเกตพฤติกรรม")
    expect(box(MAX).value).toBe("15")
  })

  it("never changes the full score of an activity that exists", () => {
    show({ activity })
    choose(TYPE, "ปฏิบัติการ (Lab)")
    expect(box(MAX).value).toBe("20")
  })
})

describe("ActivityForm: links to objectives", () => {
  it("three ticked objectives share exactly 100, and are saved with the activity", async () => {
    const onClose = show()
    fillNew()
    tick(1)
    tick(2)
    expect(["1.1", "1.2", "1.3"].map(share)).toEqual(["33.33", "33.33", "33.34"])
    save()
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(api.replaceCriteria).toHaveBeenCalledWith("k1", [
      ...criteria.cells,
      { activityId: "new", objectiveId: "o1", weight: 33.33 },
      { activityId: "new", objectiveId: "o2", weight: 33.33 },
      { activityId: "new", objectiveId: "o3", weight: 33.34 },
    ])
  })

  it("untouched links are not sent", async () => {
    const onClose = show({ activity })
    fill(NAME, "Quiz หนึ่ง")
    save()
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(api.update).toHaveBeenCalledWith("a1", expect.objectContaining({ name: "Quiz หนึ่ง" }))
    expect(api.replaceCriteria).not.toHaveBeenCalled()
  })
})

describe("ActivityForm: errors", () => {
  it.each([
    [MAX, WEIGHT, "มี 2 คะแนนสูงกว่าคะแนนเต็มใหม่ — แก้คะแนนเหล่านั้นก่อน"],
    [WEIGHT, MAX, "กิจกรรมอื่นรวม 80% แล้ว — ใส่ได้ไม่เกิน 20%"],
    [WEIGHT, MAX, "น้ำหนักรวมเกิน 100%"],
  ])("a 422 goes under the field it is about: %s", async (field, other, message) => {
    api.update.mockRejectedValue(new ApiError(422, message))
    const onClose = show({ activity })
    save()
    await waitFor(() => expect(errorOf(field)).toBe(message))
    expect(errorOf(other)).toBeUndefined()
    expect(toast.error).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it.each([
    [422, "ประเภทที่กำหนดเองต้องมีชื่อ"],
    [500, "บันทึกคะแนนเต็มไม่สำเร็จ"],
  ])("any other failure (%i) is a toast, and the form stays open", async (status, message) => {
    api.update.mockRejectedValue(new ApiError(status, message))
    const onClose = show({ activity })
    save()
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(message))
    expect(errorOf(MAX)).toBeUndefined()
    expect(onClose).not.toHaveBeenCalled()
  })

  it("invalid input is explained and not sent", () => {
    show()
    fill(MAX, "0")
    save()
    expect(errorOf(NAME)).toBe("กรอกชื่อกิจกรรมก่อน")
    expect(errorOf(MAX)).toBe("คะแนนเต็มต้องมากกว่า 0")
    expect(errorOf(WEIGHT)).toContain("เหลือ 70%")
    expect(screen.getByText(/เลือกจุดประสงค์ที่กิจกรรมนี้วัด/)).toBeTruthy()
    expect(api.create).not.toHaveBeenCalled()
  })
})

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Clo } from "../clos/clo.types.ts"
import type { Activity, Cell, Criteria, CriteriaMeta } from "./activity.types.ts"
import { CriteriaMatrix } from "./CriteriaMatrix.tsx"
import { useCriteria } from "./useActivities.ts"

/**
 * The matrix tab as the teacher uses it: type a %, clear a cell, "แบ่งเท่ากัน".
 * Each save replaces the whole matrix (FR-44), so a save that misses an earlier
 * edit deletes it. The mocked API keeps a matrix, as the server does.
 */
const api = vi.hoisted(() => ({ criteria: vi.fn(), replaceCriteria: vi.fn() }))
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock("./activities.api.ts", () => ({ activitiesApi: api }))
vi.mock("sonner", () => ({ toast }))

const objectives: Criteria["objectives"] = [
  { id: "o1", cloId: "c1", label: "1.1", weight: 100 },
  { id: "o2", cloId: "c2", label: "2.1", weight: 100 },
]
const names = { a1: "Quiz", a2: "Final" }
const activities = Object.entries(names).map(([id, name], order) => ({
  id,
  name,
  type: "TEST",
  typeLabel: "",
  assessmentMethod: "EXAM",
  assessmentLabel: "",
  criteriaNote: "",
  weight: 50,
  maxScore: 20,
  passScore: 10,
  passMark: 50,
  order,
  closedAt: null,
  scoredCount: 0,
  studentCount: 30,
})) satisfies Activity[]
const clo = (id: string, number: number, computedWeight = 50): Clo =>
  ({ id, number, description: `CLO ${number}`, weight: 50, computedWeight }) as Clo

let saved: Cell[]
const answer = (): Criteria & { meta: CriteriaMeta } => {
  const sums: Record<string, number> = {}
  for (const c of saved) sums[c.activityId] = (sums[c.activityId] ?? 0) + c.weight
  return {
    objectives,
    activities: activities.map(({ id, name, weight }) => ({ id, name, weight })),
    cells: saved,
    meta: {
      activityWeightSums: sums,
      cloWeights: {},
      unlinkedActivityIds: activities.filter((a) => !(a.id in sums)).map((a) => a.id),
      unmeasuredObjectiveIds: objectives
        .filter((o) => !saved.some((c) => c.objectiveId === o.id))
        .map((o) => o.id),
      objectiveWeightSums: { c1: 100, c2: 100 },
      totalWeight: 100,
      isReadyForDashboard: false,
    },
  }
}

/** PUTs that wait to be answered; `ok` stores the matrix, `fail` leaves it alone. */
let waiting: { ok: () => void; fail: (message: string) => void }[]
const holdSaves = () => {
  waiting = []
  api.replaceCriteria.mockImplementation(
    (_course: string, cells: Cell[]) =>
      new Promise<void>((resolve, reject) =>
        waiting.push({
          ok: () => {
            saved = cells
            resolve()
          },
          fail: (message) => reject(new Error(message)),
        }),
      ),
  )
}

const onSyncWeights = vi.fn()
function Page({ canWrite, clos }: { canWrite: boolean; clos: Clo[] }) {
  const { data } = useCriteria("k1")
  if (!data) return null
  return (
    <CriteriaMatrix
      courseId="k1"
      criteria={data}
      activities={activities}
      clos={clos}
      weightsComplete
      canWrite={canWrite}
      onSyncWeights={onSyncWeights}
    />
  )
}
const show = async (canWrite = true, clos = [clo("c1", 1), clo("c2", 2)]) => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <Page canWrite={canWrite} clos={clos} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  await screen.findByRole("table")
}

const box = (activity: string, n: number) =>
  screen.getByLabelText<HTMLInputElement>(new RegExp(`^สัดส่วนของ ${activity} ที่วัด CLO ${n}`))
const type = (activity: string, n: number, value: string) => {
  const input = box(activity, n)
  act(() => input.focus())
  fireEvent.change(input, { target: { value } })
  return input
}
const enter = (activity: string, n: number, value: string) => {
  const input = type(activity, n, value)
  act(() => input.blur())
}
const row = (activity: string) => box(activity, 1).closest("tr")!
const settle = () => act(() => new Promise((r) => setTimeout(r, 20)))
const byKey = (cells: Cell[]) =>
  Object.fromEntries(cells.map((c) => [`${c.activityId}/${c.objectiveId}`, c.weight]))

beforeEach(() => {
  vi.clearAllMocks()
  saved = [
    { activityId: "a1", objectiveId: "o1", weight: 40 },
    { activityId: "a2", objectiveId: "o2", weight: 100 },
  ]
  api.criteria.mockImplementation(() => Promise.resolve(answer()))
  api.replaceCriteria.mockImplementation((_course: string, cells: Cell[]) => {
    saved = cells
    return Promise.resolve()
  })
})
afterEach(cleanup)

describe("typing in a cell", () => {
  it("saves on blur and keeps every other cell", async () => {
    await show()
    enter("Quiz", 1, "50")
    await waitFor(() => expect(byKey(saved)).toEqual({ "a1/o1": 50, "a2/o2": 100 }))
    await waitFor(() => expect(box("Quiz", 1).value).toBe("50"))
  })

  it("saves on Enter, once", async () => {
    await show()
    fireEvent.keyDown(type("Quiz", 2, "60"), { key: "Enter" })
    await settle()
    expect(api.replaceCriteria).toHaveBeenCalledTimes(1)
    expect(byKey(saved)).toEqual({ "a1/o1": 40, "a1/o2": 60, "a2/o2": 100 })
  })

  it("unlinks when cleared", async () => {
    await show()
    enter("Quiz", 1, "")
    await waitFor(() => expect(byKey(saved)).toEqual({ "a2/o2": 100 }))
  })

  it.each(["0", "101", "-5", "abc"])("does not send %s, and shows the saved value", async (v) => {
    await show()
    expect(type("Quiz", 1, v).getAttribute("aria-invalid")).toBe("true")
    act(() => box("Quiz", 1).blur())
    await settle()
    expect(api.replaceCriteria).not.toHaveBeenCalled()
    expect(box("Quiz", 1).value).toBe("40")
  })

  it("does not send a value that did not change", async () => {
    await show()
    enter("Quiz", 1, "40")
    await settle()
    expect(api.replaceCriteria).not.toHaveBeenCalled()
  })

  it("Escape saves nothing and puts the saved value back; the next edit still saves", async () => {
    await show()
    fireEvent.keyDown(type("Quiz", 1, "70"), { key: "Escape" })
    await settle()
    expect(api.replaceCriteria).not.toHaveBeenCalled()
    expect(box("Quiz", 1).value).toBe("40")
    enter("Quiz", 1, "80")
    await waitFor(() => expect(byKey(saved)["a1/o1"]).toBe(80))
  })

  it("is read-only without the right to write", async () => {
    await show(false)
    for (const input of screen.getAllByRole<HTMLInputElement>("textbox"))
      expect(input.disabled).toBe(true)
    expect(screen.queryByRole("button", { name: "แบ่งเท่ากัน" })).toBeNull()
  })
})

describe("edits faster than the server", () => {
  it("keeps both of two quick edits", async () => {
    holdSaves()
    await show()
    enter("Quiz", 1, "50")
    await settle()
    enter("Quiz", 2, "50")
    await settle()
    act(() => waiting[0]!.ok())
    await waitFor(() => expect(waiting).toHaveLength(2))
    act(() => waiting[1]!.ok())
    await settle()
    expect(byKey(saved)).toEqual({ "a1/o1": 50, "a1/o2": 50, "a2/o2": 100 })
    expect([box("Quiz", 1).value, box("Quiz", 2).value]).toEqual(["50", "50"])
  })

  it("keeps both even before the screen has redrawn", async () => {
    await show()
    enter("Quiz", 1, "50")
    enter("Quiz", 2, "50")
    await settle()
    expect(byKey(saved)).toEqual({ "a1/o1": 50, "a1/o2": 50, "a2/o2": 100 })
  })

  it("sends one matrix at a time, so an old one cannot land last", async () => {
    holdSaves()
    await show()
    enter("Quiz", 1, "50")
    await settle()
    enter("Quiz", 1, "60")
    await settle()
    expect(waiting).toHaveLength(1)
    act(() => waiting[0]!.ok())
    await waitFor(() => expect(waiting).toHaveLength(2))
    act(() => waiting[1]!.ok())
    await settle()
    expect(byKey(saved)["a1/o1"]).toBe(60)
  })

  it("แบ่งเท่ากัน includes the edit just typed", async () => {
    await show()
    enter("Quiz", 2, "10")
    fireEvent.click(screen.getByRole("button", { name: "แบ่งเท่ากัน" }))
    await settle()
    expect(byKey(saved)).toEqual({ "a1/o1": 50, "a1/o2": 50, "a2/o2": 100 })
  })

  it("shows the cell, the row's sum and the warnings of the edit while it is saving", async () => {
    holdSaves()
    await show()
    expect(row("Quiz").textContent).toContain("40%")
    expect(screen.getByText(/สัดส่วนยังไม่ครบ 100%/)).toBeTruthy()
    enter("Quiz", 1, "100")
    await settle()
    expect(box("Quiz", 1).value).toBe("100")
    expect(row("Quiz").textContent).toContain("100% ✓")
    expect(screen.queryByText(/สัดส่วนยังไม่ครบ 100%/)).toBeNull()
  })

  it("does not offer the computed CLO weights until they are computed from the edit", async () => {
    holdSaves()
    await show(true, [clo("c1", 1, 20), clo("c2", 2, 50)])
    enter("Quiz", 1, "100")
    await settle()
    const sync = () =>
      screen.queryByRole<HTMLButtonElement>("button", { name: /ใช้ค่าที่คำนวณได้/ })
    expect(sync()?.disabled ?? true).toBe(true)
    act(() => waiting[0]!.ok())
    await waitFor(() => expect(sync()?.disabled).toBe(false))
  })
})

describe("a save the server refuses", () => {
  it("shows the error and goes back to the server's value", async () => {
    holdSaves()
    await show()
    enter("Quiz", 1, "50")
    await settle()
    act(() => waiting[0]!.fail("บันทึกไม่ได้"))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("บันทึกไม่ได้"))
    await waitFor(() => expect(box("Quiz", 1).value).toBe("40"))
    expect(row("Quiz").textContent).toContain("40%")
  })

  it("shows the first error even when another edit followed it", async () => {
    holdSaves()
    await show()
    enter("Quiz", 1, "50")
    await settle()
    enter("Quiz", 2, "50")
    await settle()
    act(() => waiting[0]!.fail("ครั้งแรก"))
    await waitFor(() => expect(waiting).toHaveLength(2))
    act(() => waiting[1]!.fail("ครั้งที่สอง"))
    await settle()
    expect(toast.error.mock.calls).toEqual([["ครั้งแรก"], ["ครั้งที่สอง"]])
    expect([box("Quiz", 1).value, box("Quiz", 2).value]).toEqual(["40", ""])
  })
})

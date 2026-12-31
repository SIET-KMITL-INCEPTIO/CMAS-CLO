import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "../../lib/apiClient.ts"
import { useAuthStore } from "../auth/useAuthStore.ts"
import type { Clo } from "../clos/clo.types.ts"
import type { Course } from "../courses/course.types.ts"
import type { Activity, ActivityListMeta, Criteria, CriteriaMeta } from "./activity.types.ts"
import Activities from "./Activities.page.tsx"

/** The activities page over a stand-in API that keeps the group weights as the server does. */
const api = vi.hoisted(() => ({
  list: vi.fn(),
  criteria: vi.fn(),
  reorder: vi.fn(),
  setGroupWeights: vi.fn(),
}))
const closApi = vi.hoisted(() => ({ list: vi.fn(), objectives: vi.fn(), update: vi.fn() }))
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock("./activities.api.ts", () => ({ activitiesApi: api }))
vi.mock("../clos/clos.api.ts", () => ({ closApi }))
vi.mock("sonner", () => ({ toast }))

type GroupBody = { mode: "MANUAL" | "GROUP"; weights?: Record<string, number> }

const activity = (id: string, type: Activity["type"], weight: number, order: number): Activity => ({
  id,
  name: `งาน ${id}`,
  type,
  typeLabel: "",
  assessmentMethod: "EXAM",
  assessmentLabel: "",
  criteriaNote: "",
  weight,
  maxScore: 20,
  passScore: 10,
  passMark: 50,
  order,
  closedAt: null,
  scoredCount: 0,
  studentCount: 0,
})
const clo = (id: string, number: number, weight: number | null, computedWeight: number): Clo => ({
  id,
  number,
  description: `ผลลัพธ์ ${number}`,
  weight,
  levelSource: "AUTO",
  bloomLevel: null,
  soloLevel: null,
  computedWeight,
  objectiveCount: 1,
  isMeasured: true,
})
const course = (id: string) =>
  ({ id, instructors: [{ userId: "u1", name: "สมชาย" }], counts: { students: 0 } }) as Course

let activities: Activity[]
let mode: ActivityListMeta["weightMode"]
let groupWeights: Record<string, number>
let clos: Clo[]

beforeEach(() => {
  activities = [
    activity("a1", "TEST", 30.1, 0),
    activity("a2", "TEST", 20.2, 1),
    activity("a3", "LAB", 49.7, 2),
  ]
  mode = "MANUAL"
  groupWeights = {}
  clos = [clo("c1", 1, 50, 60), clo("c2", 2, 39.6, 40)]
  api.list.mockImplementation(async () => ({
    activities,
    meta: {
      totalWeight: 100,
      isWeightComplete: true,
      weightMode: mode,
      groupWeights,
      customTypes: [],
      customMethods: [],
    } satisfies ActivityListMeta,
  }))
  api.criteria.mockImplementation(async (): Promise<Criteria & { meta: CriteriaMeta }> => ({
    objectives: clos.map((c) => ({ id: `o${c.number}`, cloId: c.id, label: "1", weight: 100 })),
    activities,
    cells: activities.map((a) => ({ activityId: a.id, objectiveId: "o1", weight: 100 })),
    meta: {
      activityWeightSums: Object.fromEntries(activities.map((a) => [a.id, 100])),
      cloWeights: {},
      unlinkedActivityIds: [],
      unmeasuredObjectiveIds: [],
      objectiveWeightSums: {},
      totalWeight: 100,
      isReadyForDashboard: true,
    },
  }))
  api.reorder.mockResolvedValue({})
  api.setGroupWeights.mockImplementation(async (_id: string, body: GroupBody) => accept(body))
  closApi.list.mockImplementation(async () => ({
    clos,
    meta: { weightSum: 0, weightWarnings: [], cloPassMark: 60 },
  }))
  closApi.objectives.mockResolvedValue([])
  closApi.update.mockResolvedValue({})
  signIn("INSTRUCTOR")
})
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
  useAuthStore.setState({ me: null })
})

const signIn = (role: "INSTRUCTOR" | "ADMIN") =>
  useAuthStore.setState({
    me: {
      id: "u1",
      email: "a@kmitl.ac.th",
      name: "สมชาย",
      role,
      status: "ACTIVE",
      courseCount: 1,
    },
  })

/** What the server does with a body it takes: the weights are replaced as a whole. */
function accept(body: GroupBody) {
  mode = body.mode
  groupWeights = body.weights ?? groupWeights
  return {}
}
/** The next group save waits for the test to answer it. */
function holdGroupSave() {
  let resolve!: () => void
  let reject!: (e: Error) => void
  api.setGroupWeights.mockImplementationOnce(
    (_id: string, body: GroupBody) =>
      new Promise((ok, no) => {
        resolve = () => ok(accept(body))
        reject = no
      }),
  )
  return { resolve: () => resolve(), reject: (e: Error) => reject(e) }
}

const page = (id: string, view: string, client: QueryClient) => (
  <QueryClientProvider client={client}>
    <MemoryRouter initialEntries={[`/courses/${id}/activities?view=${view}`]}>
      <Routes>
        <Route element={<Outlet context={{ course: course(id) }} />}>
          <Route path="/courses/:courseId/activities" element={<Activities />} />
        </Route>
      </Routes>
    </MemoryRouter>
  </QueryClientProvider>
)
async function open(view: "list" | "matrix" = "list") {
  render(page("k1", view, new QueryClient({ defaultOptions: { queries: { retry: false } } })))
  await screen.findByRole("table")
}
const groupBox = (label: string) =>
  screen.getByLabelText<HTMLInputElement>(`น้ำหนักของกลุ่ม ${label} ในวิชา (%)`)
const LAB = "ปฏิบัติการ (Lab)"
const setGroup = (label: string, value: string) => {
  fireEvent.change(groupBox(label), { target: { value } })
  fireEvent.blur(groupBox(label))
}
/** Long enough for a request that should not be there to show itself. */
const settle = () => act(() => new Promise((r) => setTimeout(r, 20)))
const sent = () => api.setGroupWeights.mock.calls.map(([, body]) => body as GroupBody)

describe("Activities: group weights", () => {
  beforeEach(() => {
    mode = "GROUP"
    groupWeights = { TEST: 50, LAB: 20 }
  })

  it("leaves out a group that no longer has an activity", async () => {
    groupWeights = { TEST: 50, LAB: 20, PROJECT: 30 }
    await open()
    setGroup("สอบ", "60")
    await waitFor(() => expect(api.setGroupWeights).toHaveBeenCalledOnce())
    expect(sent()[0]).toEqual({ mode: "GROUP", weights: { TEST: 60, LAB: 20 } })
  })

  it("two groups edited quickly are both kept", async () => {
    const first = holdGroupSave()
    await open()
    setGroup("สอบ", "60")
    setGroup(LAB, "40")
    await settle()
    first.resolve()
    await waitFor(() => expect(groupWeights).toEqual({ TEST: 60, LAB: 40 }))
    await settle()
    expect(groupBox("สอบ").value).toBe("60")
    expect(groupBox(LAB).value).toBe("40")
  })

  it("keeps the first even when the list has not reloaded before the second is sent", async () => {
    await open()
    api.list.mockReturnValue(new Promise(() => undefined))
    setGroup("สอบ", "60")
    await waitFor(() => expect(groupWeights.TEST).toBe(60))
    await settle()
    setGroup(LAB, "40")
    await waitFor(() => expect(groupWeights).toEqual({ TEST: 60, LAB: 40 }))
  })

  it("a refused edit is reported and not sent again with the next one", async () => {
    const first = holdGroupSave()
    await open()
    setGroup("สอบ", "90")
    setGroup(LAB, "40")
    await settle()
    first.reject(new ApiError(422, "น้ำหนักกลุ่มรวม 110% เกิน 100%"))
    await waitFor(() => expect(groupWeights).toEqual({ TEST: 50, LAB: 40 }))
    expect(toast.error).toHaveBeenCalledExactlyOnceWith("น้ำหนักกลุ่มรวม 110% เกิน 100%")
    expect(sent().at(-1)?.weights).toEqual({ TEST: 50, LAB: 40 })
    await waitFor(() => expect(groupBox("สอบ").value).toBe("50"))
  })

  it("an edit still waiting goes to its own course after the user opens another", async () => {
    const first = holdGroupSave()
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const view = render(page("k1", "list", client))
    await screen.findByRole("table")
    setGroup("สอบ", "60")
    setGroup(LAB, "40")
    await settle()
    view.rerender(page("k2", "list", client))
    await screen.findByRole("table")
    first.resolve()
    await waitFor(() => expect(api.setGroupWeights).toHaveBeenCalledTimes(2))
    expect(api.setGroupWeights.mock.calls.map(([id]) => id as string)).toEqual(["k1", "k1"])
  })
})

describe("Activities: the list", () => {
  it("switching to GROUP starts from the sum of each group", async () => {
    await open()
    fireEvent.click(screen.getByRole("button", { name: "ต่อกลุ่มประเภท" }))
    await waitFor(() => expect(api.setGroupWeights).toHaveBeenCalledOnce())
    expect(sent()[0]).toEqual({ mode: "GROUP", weights: { TEST: 50.3, LAB: 49.7 } })
  })

  it("choosing the mode already in use sends nothing", async () => {
    await open()
    fireEvent.click(screen.getByRole("button", { name: "ทีละกิจกรรม" }))
    await settle()
    expect(api.setGroupWeights).not.toHaveBeenCalled()
  })

  it("moving a row down sends the order with the two swapped", async () => {
    await open()
    fireEvent.click(screen.getByLabelText("เลื่อน งาน a1 ลง"))
    await waitFor(() => expect(api.reorder).toHaveBeenCalledWith("k1", ["a2", "a1", "a3"]))
  })

  it("without activity.write there is nothing to edit with", async () => {
    signIn("ADMIN")
    mode = "GROUP"
    groupWeights = { TEST: 50, LAB: 50 }
    await open()
    expect(screen.getByText("งาน a1")).toBeTruthy()
    for (const name of [/เพิ่มกิจกรรม/, "แก้ไข", "ทำสำเนา", "ลบ", /^เลื่อน/, "ต่อกลุ่มประเภท"])
      expect(screen.queryAllByRole("button", { name })).toEqual([])
    expect(groupBox("สอบ").disabled).toBe(true)
  })
})

describe("Activities: the matrix", () => {
  const SYNC = "ใช้ค่าที่คำนวณได้ทุกข้อ"

  it("syncs only the CLOs whose plan is off by 0.5 or more", async () => {
    clos = [clo("c1", 1, 50, 60), clo("c2", 2, 39.6, 40), clo("c3", 3, 9.5, 10)]
    await open("matrix")
    fireEvent.click(screen.getByRole("button", { name: SYNC }))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("ใช้ค่าที่คำนวณได้แล้ว"))
    expect(closApi.update.mock.calls).toEqual([
      ["c1", { weight: 60 }],
      ["c3", { weight: 10 }],
    ])
  })

  it("without activity.write the cells are locked and the sync is not offered", async () => {
    signIn("ADMIN")
    await open("matrix")
    expect(screen.getAllByRole<HTMLInputElement>("textbox").every((b) => b.disabled)).toBe(true)
    expect(screen.queryByRole("button", { name: SYNC })).toBeNull()
  })
})

import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { ReactNode } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { ActivityInput, Cell } from "./activity.types.ts"
import { useReplaceCriteria, useSaveActivity } from "./useActivities.ts"

/**
 * Saving the activity form: the activity, then the whole matrix (FR-44). The
 * mocked API keeps activities and cells, so the tests read what is left on the
 * server, whatever requests got it there.
 */
const api = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  criteria: vi.fn(),
  replaceCriteria: vi.fn(),
}))
vi.mock("./activities.api.ts", () => ({ activitiesApi: api }))

const body: ActivityInput = { name: "Quiz", type: "TEST", maxScore: 20, weight: 30 }
let stored: Map<string, Partial<ActivityInput>>
let cells: Cell[]

beforeEach(() => {
  vi.resetAllMocks()
  stored = new Map([["a1", { name: "Old" }]])
  cells = [
    { activityId: "a1", objectiveId: "o1", weight: 100 },
    { activityId: "a2", objectiveId: "o1", weight: 100 },
  ]
  let n = 0
  api.create.mockImplementation((_course: string, b: ActivityInput) => {
    const id = `new${++n}`
    stored.set(id, b)
    return Promise.resolve({ id, ...b })
  })
  api.update.mockImplementation((id: string, b: Partial<ActivityInput>) => {
    stored.set(id, { ...stored.get(id), ...b })
    return Promise.resolve({ id, ...stored.get(id) })
  })
  api.remove.mockImplementation((id: string) => {
    stored.delete(id)
    return Promise.resolve({ deleted: true })
  })
  api.criteria.mockImplementation(() => Promise.resolve({ cells }))
  api.replaceCriteria.mockImplementation((_course: string, next: Cell[]) => {
    cells = next
    return Promise.resolve()
  })
})
afterEach(cleanup)

const mount = <T,>(hook: () => T) => {
  const client = new QueryClient()
  return renderHook(hook, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  }).result
}
type Save = Parameters<ReturnType<typeof useSaveActivity>["mutateAsync"]>[0]
const run = (hook: { current: ReturnType<typeof useSaveActivity> }, a: Save) =>
  act(() =>
    hook.current.mutateAsync(a).then(
      () => "saved",
      (err: Error) => err.message,
    ),
  )
const named = (name: string) => [...stored.values()].filter((a) => a.name === name)

describe("useSaveActivity", () => {
  it("updates an activity and swaps in only its own links", async () => {
    const hook = mount(() => useSaveActivity("k1"))
    await run(hook, { activityId: "a1", body: { name: "New" }, links: { o2: 60, o3: 40 } })
    expect([...stored]).toEqual([["a1", { name: "New" }]])
    expect(cells).toEqual([
      { activityId: "a2", objectiveId: "o1", weight: 100 },
      { activityId: "a1", objectiveId: "o2", weight: 60 },
      { activityId: "a1", objectiveId: "o3", weight: 40 },
    ])
  })

  it("creates an activity without an id and links the new one", async () => {
    const hook = mount(() => useSaveActivity("k1"))
    await run(hook, { activityId: null, body, links: { o2: 100 } })
    expect(stored.get("new1")).toEqual(body)
    expect(cells).toHaveLength(3)
    expect(cells).toContainEqual({ activityId: "new1", objectiveId: "o2", weight: 100 })
  })

  it("leaves the matrix alone when links is null", async () => {
    const hook = mount(() => useSaveActivity("k1"))
    await run(hook, { activityId: "a1", body: { name: "New" }, links: null })
    expect(api.criteria).not.toHaveBeenCalled()
    expect(api.replaceCriteria).not.toHaveBeenCalled()
  })

  it("does not touch the matrix when the activity itself is refused", async () => {
    api.update.mockRejectedValueOnce(new Error("422"))
    const hook = mount(() => useSaveActivity("k1"))
    expect(await run(hook, { activityId: "a1", body, links: { o2: 100 } })).toBe("422")
    expect(api.replaceCriteria).not.toHaveBeenCalled()
  })

  it("leaves no half-saved activity behind when its links fail, and a retry makes one", async () => {
    api.replaceCriteria.mockRejectedValueOnce(new Error("links failed"))
    const hook = mount(() => useSaveActivity("k1"))
    const save = { activityId: null, body, links: { o2: 100 } }
    expect(await run(hook, save)).toBe("links failed")
    // Left there, its weight would count against the form's own on the retry.
    expect(named("Quiz")).toHaveLength(0)
    expect(await run(hook, save)).toBe("saved")
    expect(named("Quiz")).toHaveLength(1)
  })

  it("a retry reuses the half-saved activity when it could not be taken back", async () => {
    api.replaceCriteria.mockRejectedValueOnce(new Error("offline"))
    api.remove.mockRejectedValueOnce(new Error("offline too"))
    const hook = mount(() => useSaveActivity("k1"))
    expect(await run(hook, { activityId: null, body, links: { o2: 100 } })).toBe("offline")
    const again = { ...body, name: "Quiz 2" }
    expect(await run(hook, { activityId: null, body: again, links: { o2: 100 } })).toBe("saved")
    expect([...stored.keys()]).toEqual(["a1", "new1"])
    expect(stored.get("new1")?.name).toBe("Quiz 2")
    expect(cells).toContainEqual({ activityId: "new1", objectiveId: "o2", weight: 100 })
    // Saved in full: the next new activity is a new one.
    await run(hook, { activityId: null, body: { ...body, name: "Quiz 3" }, links: { o2: 100 } })
    expect(stored.size).toBe(3)
  })

  it("never deletes an activity that was there before", async () => {
    api.replaceCriteria.mockRejectedValueOnce(new Error("links failed"))
    const hook = mount(() => useSaveActivity("k1"))
    await run(hook, { activityId: "a1", body: { name: "New" }, links: { o2: 100 } })
    expect(stored.has("a1")).toBe(true)
  })

  it("waits for a matrix save still on its way, and keeps its edit", async () => {
    let land = () => {}
    api.replaceCriteria.mockImplementationOnce(
      (_course: string, next: Cell[]) =>
        new Promise<void>((done) => {
          land = () => {
            cells = next
            done()
          }
        }),
    )
    const hook = mount(() => ({ save: useSaveActivity("k1"), matrix: useReplaceCriteria("k1") }))
    act(() => {
      hook.current.matrix.mutate([{ activityId: "a2", objectiveId: "o1", weight: 70 }])
      hook.current.save.mutate({ activityId: "a1", body: {}, links: { o2: 100 } })
    })
    await act(() => new Promise((r) => setTimeout(r, 20)))
    act(() => land())
    await waitFor(() =>
      expect(cells).toEqual([
        { activityId: "a2", objectiveId: "o1", weight: 70 },
        { activityId: "a1", objectiveId: "o2", weight: 100 },
      ]),
    )
  })
})

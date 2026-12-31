import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { ReactNode } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "../../lib/apiClient.ts"
import { useCourseList, useDeleteCourse, useSaveCourse } from "./useCourses.ts"

/** Writes to a course, and what the lists on screen show afterwards. */
const api = vi.hoisted(() => ({
  list: vi.fn(),
  update: vi.fn(),
  addInstructor: vi.fn(),
  removeInstructor: vi.fn(),
  remove: vi.fn(),
}))
vi.mock("./courses.api.ts", () => ({ coursesApi: api }))

const listOf = (...ids: string[]) => ({ courses: ids.map((id) => ({ id })), meta: {} })

beforeEach(() => {
  api.list.mockResolvedValue(listOf("k1", "k2"))
  api.update.mockResolvedValue({})
  api.addInstructor.mockResolvedValue({})
  api.removeInstructor.mockResolvedValue({})
  api.remove.mockResolvedValue({ deleted: true })
})
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

/** The hook beside the course list, once the list is on screen. */
async function mount<T>(hook: () => T) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const { result } = renderHook(() => ({ write: hook(), list: useCourseList() }), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  })
  const ids = () => result.current.list.data?.courses.map((c) => c.id)
  await waitFor(() => expect(ids()).toEqual(["k1", "k2"]))
  return { result, ids }
}

describe("useSaveCourse", () => {
  it("sends no settings when there are none, only the staff changes", async () => {
    const { result } = await mount(useSaveCourse)
    await act(() =>
      result.current.write.mutateAsync({
        courseId: "k1",
        body: null,
        add: ["u3"],
        remove: ["u2"],
      }),
    )
    expect(api.update).not.toHaveBeenCalled()
    expect(api.addInstructor.mock.calls).toEqual([["k1", "u3"]])
    expect(api.removeInstructor.mock.calls).toEqual([["k1", "u2"]])
  })

  it("refreshes the lists when a removal is refused: the settings were already saved", async () => {
    api.removeInstructor.mockRejectedValue(new ApiError(422, "รายวิชาต้องมีผู้สอนอย่างน้อย 1 คน"))
    const { result, ids } = await mount(useSaveCourse)
    api.list.mockResolvedValue(listOf("k1", "k2", "k3"))
    await act(async () => {
      await expect(
        result.current.write.mutateAsync({
          courseId: "k1",
          body: { name: "ใหม่" },
          add: [],
          remove: ["u2"],
        }),
      ).rejects.toThrow("อย่างน้อย 1 คน")
    })
    expect(api.update).toHaveBeenCalledWith("k1", { name: "ใหม่" })
    await waitFor(() => expect(ids()).toEqual(["k1", "k2", "k3"]))
  })
})

describe("useDeleteCourse", () => {
  it("takes the course off the list before the refresh answers", async () => {
    const { result, ids } = await mount(useDeleteCourse)
    api.list.mockReturnValue(new Promise(() => {}))
    await act(() => result.current.write.mutateAsync("k1"))
    await waitFor(() => expect(ids()).toEqual(["k2"]))
  })

  it("leaves the course on the list when the delete fails", async () => {
    api.remove.mockRejectedValue(new ApiError(500, "ระบบขัดข้อง"))
    const { result, ids } = await mount(useDeleteCourse)
    api.list.mockReturnValue(new Promise(() => {}))
    await act(async () => {
      await expect(result.current.write.mutateAsync("k1")).rejects.toThrow("ระบบขัดข้อง")
    })
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2))
    expect(ids()).toEqual(["k1", "k2"])
  })
})

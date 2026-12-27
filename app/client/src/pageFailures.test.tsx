/**
 * #191: whatever the API answers, no page goes white. Every page of
 * pages.config.ts is opened in the real App with each kind of failure behind it,
 * so a new page is tested the day it joins the route table.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { Suspense } from "react"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import App from "./App.tsx"
import { useAuthStore } from "./features/auth/useAuthStore.ts"
import { ErrorBoundary } from "./components/page/ErrorBoundary.tsx"
import { appRoutes, courseRoutes, page, publicRoutes } from "./pages.config.ts"

const COURSE = {
  id: "c1",
  code: "CS101",
  name: "การเขียนโปรแกรม",
  nameEn: null,
  semester: 1,
  year: 2569,
  section: "01",
  credits: "3",
  lectureHours: "3",
  practiceHours: "0",
  selfStudyHours: "6",
  gradeScale: "LETTER",
  gradeMethod: "CRITERION_REFERENCED",
  weightMode: "MANUAL",
  passCriteria: 50,
  cloPassMark: 60,
  classTarget: 80,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  counts: { clos: 1, activities: 1, students: 1 },
  instructors: [{ userId: "u1", name: "สมชาย" }],
  readiness: { blockers: [] },
}
/** ADMIN: the one role that every page opens for. */
const ME = {
  id: "u1",
  email: "a@kmitl.ac.th",
  name: "สมชาย",
  role: "ADMIN",
  status: "ACTIVE",
  courseCount: 1,
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  })
const data = (value: unknown) => json(200, { success: true, data: value })

const FAILURES: Record<string, () => Response> = {
  "a 500": () => json(500, { success: false, message: "ระบบขัดข้อง — ลองใหม่อีกครั้ง" }),
  "a 503": () =>
    json(503, { success: false, message: "ระบบไม่ว่างชั่วคราว — รอสักครู่แล้วลองใหม่" }),
  "a proxy's own page": () => new Response("<h1>Bad gateway</h1>", { status: 502 }),
  "no network": () => {
    throw new TypeError("Failed to fetch")
  },
}
/** A 200 whose content is not what the page was written for. */
const WRONG_SHAPES: Record<string, () => Response> = {
  "no data at all": () => json(200, {}),
  "null data": () => data(null),
  "an object for a list": () => data({}),
  "a list of nulls": () => data([null]),
  "a string": () => data("oops"),
  "a page of HTML": () => new Response("<html></html>", { status: 200 }),
}

/** The session starts and, unless told otherwise, the course loads; all else is `answer`. */
function serve(answer: (path: string) => Response, { course = true } = {}) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: { signal?: AbortSignal }) => {
      const path = new URL(input, "http://x").pathname.replace(/^\/api\/v1/, "")
      if (path === "/auth/refresh") return data({ accessToken: "t", user: ME })
      // The live stream stays open and says nothing.
      if (path === "/events")
        return new Promise<Response>((_, reject) =>
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))),
        )
      if (course && path === "/courses/c1") return data(COURSE)
      return answer(path)
    }),
  )
}

const url = (path: string) =>
  path.startsWith("/") ? path : `/courses/c1/${path}`.replace(/\/$/, "")
const allRoutes = [...publicRoutes, ...appRoutes, ...courseRoutes]
const signedInPages = [...appRoutes, ...courseRoutes].map((r) => ({ path: url(r.path) }))
const publicPages = publicRoutes.map((r) => ({ path: r.path }))

// A page may send the user on to another one (Home does), so all are in first.
beforeAll(() => Promise.all(allRoutes.map((r) => r.element.load())), 60_000)
beforeEach(() => {
  // React and the boundary both report a crash on the console; here it is expected.
  vi.spyOn(console, "error").mockImplementation(() => undefined)
  useAuthStore.setState({ status: "checking", me: null, accessToken: null })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function open(path: string) {
  window.history.pushState(null, "", path)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  await act(async () => {
    render(
      <QueryClientProvider client={client}>
        <App />
      </QueryClientProvider>,
    )
  })
  // Until nothing is loading any more: a spinner that never ends is a failure too.
  // Nor is the page blank, as it is for the instant Home takes to send the user on.
  await waitFor(
    () => {
      expect(screen.queryAllByRole("status").map((e) => e.textContent)).toEqual([])
      expect(screen.queryByRole("main")?.textContent).not.toBe("")
    },
    { timeout: 3_000 },
  )
}

/** Something to read, in Thai, and no JavaScript or browser message among it. */
function expectThai(at: HTMLElement) {
  expect(at.textContent).toMatch(/[ก-๙]{3}/)
  expect(at.textContent).not.toMatch(/undefined|null|NaN|is not |Cannot read|fetch|\[object/i)
}

describe.each(signedInPages)("$path", ({ path }) => {
  it.each(Object.entries(FAILURES))(
    "%s: says so in Thai, with a way to retry",
    async (_n, answer) => {
      serve(answer)
      await open(path)
      const main = within(screen.getByRole("main"))
      const alerts = main.getAllByRole("alert")
      expect(alerts.map((a) => a.textContent).join()).toMatch(/ไม่สำเร็จ|ผิดพลาด/)
      expect(main.getAllByRole("button", { name: "ลองใหม่" }).length).toBeGreaterThan(0)
    },
  )

  it.each(Object.entries(WRONG_SHAPES))("%s: still a page in Thai", async (_n, answer) => {
    serve(answer)
    await open(path)
    expectThai(screen.getByRole("main"))
  })
})

describe.each(signedInPages.filter((p) => p.path.startsWith("/courses/")))(
  "$path when the course itself fails",
  ({ path }) => {
    it.each(Object.entries({ ...FAILURES, ...WRONG_SHAPES }))("%s", async (_n, answer) => {
      serve(answer, { course: false })
      await open(path)
      expectThai(screen.getByRole("main"))
    })
  },
)

describe.each(publicPages)("$path", ({ path }) => {
  it.each(Object.entries({ ...FAILURES, ...WRONG_SHAPES }))(
    "%s: a page in Thai",
    async (_n, answer) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => answer()),
      )
      await open(`${path}#${"a".repeat(43)}`)
      expectThai(document.body)
    },
  )
})

describe("after a crash", () => {
  const LINK = { name: "กลับหน้าแรก" }

  it("the frame stays, retry asks again, and the page comes back", async () => {
    serve(() => data("oops"))
    await open("/courses/c1/clos")
    const main = within(screen.getByRole("main"))
    expect(main.getByRole("link", LINK).getAttribute("href")).toBe("/")
    expect(screen.getByRole("banner")).toBeTruthy()
    // The list crashed too: its message stays in the list's own box, which a phone keeps closed.
    expect(screen.getAllByRole("alert").filter((a) => a.closest(".listpane"))).toHaveLength(1)

    const nothing = { objectives: [], activities: [], cells: [] }
    const meta = { activityWeightSums: {}, cloWeights: {}, objectiveWeightSums: {}, weightSum: 0 }
    serve((path) => json(200, { data: path.endsWith("/criteria") ? nothing : [], meta }))
    await act(async () => fireEvent.click(main.getByRole("button", { name: "ลองใหม่" })))
    await waitFor(() => expect(main.getByText("ยังไม่มี CLO ในรายวิชานี้")).toBeTruthy())
  })

  it("a page file that will not download is reported once, not asked for without end", async () => {
    const loader = vi.fn(() =>
      Promise.reject(new Error("Failed to fetch dynamically imported module")),
    )
    const Page = page(loader)
    await act(async () => {
      render(
        <QueryClientProvider client={new QueryClient()}>
          <MemoryRouter>
            <ErrorBoundary>
              <Suspense fallback="รอ">
                <Page />
              </Suspense>
            </ErrorBoundary>
          </MemoryRouter>
        </QueryClientProvider>,
      )
    })
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("โหลดหน้านี้ไม่สำเร็จ"),
    )
    expect(loader).toHaveBeenCalledTimes(1)
  })
})

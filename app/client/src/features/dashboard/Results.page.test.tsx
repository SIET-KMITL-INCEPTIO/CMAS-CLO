import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { TONE } from "../../components/ui/tone.ts"
import type { Course } from "../courses/course.types.ts"
import type { Grid, GridStudent } from "../scores/score.types.ts"
import type { Attainment, ClassResultRow } from "./dashboard.types.ts"
import Results from "./Results.page.tsx"

/** The results page over a stand-in API; every percentage is the server's (FR-88). */
const api = vi.hoisted(() => ({ attainment: vi.fn(), classResults: vi.fn(), student: vi.fn() }))
const scoresApi = vi.hoisted(() => ({ grid: vi.fn() }))
vi.mock("./dashboard.api.ts", () => ({ dashboardApi: api }))
vi.mock("../scores/scores.api.ts", () => ({ scoresApi }))

const attainment: Attainment = {
  classTarget: 100,
  cloPassMark: 60,
  helpCount: 0,
  clos: [
    {
      cloId: "c1",
      number: 1,
      description: "ข้อ 1",
      target: 100,
      attainment: 50,
      status: "NOT_ACHIEVED",
      passedCount: 1,
      evaluableCount: 2,
      atRiskCount: 1,
      notEvaluatedCount: 0,
      provisionalCount: 0,
      rawMax: 20,
    },
  ],
  meta: { computable: true, blockers: [], teachingSignals: [] },
}
const result = (code: string, score: number | null, totalScore = score): ClassResultRow => ({
  studentId: `s${code}`,
  studentCode: code,
  name: `คน ${code}`,
  clos: [
    {
      cloId: "c1",
      score,
      status: score === null ? "NOT_EVALUATED" : score >= 60 ? "PASS" : "AT_RISK",
      provisional: false,
      raw: null,
    },
  ],
  totalScore,
  complete: score !== null,
  coursePassed: null,
  assessedWeight: 100,
})
const student = (code: string, over: Partial<GridStudent> = {}): GridStudent => ({
  id: `s${code}`,
  studentCode: code,
  name: `คน ${code}`,
  status: "ENROLLED",
  scores: {},
  ...over,
})
const grid = (students: GridStudent[], page = 1, total = students.length): Grid => ({
  activities: ["a1", "a2", "a3"].map((id) => ({
    id,
    name: `งาน ${id}`,
    maxScore: 20,
    passScore: 10,
    closedAt: null,
  })),
  students,
  meta: { total, page, perPage: 200, progress: {} },
})

beforeEach(() => {
  api.attainment.mockResolvedValue(attainment)
  api.classResults.mockResolvedValue([])
  scoresApi.grid.mockResolvedValue(grid([]))
})
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

function open(view: "percent" | "raw") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const course = { id: "k1", instructors: [] } as unknown as Course
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/courses/k1/results?view=${view}`]}>
        <Routes>
          <Route element={<Outlet context={{ course }} />}>
            <Route path="/courses/:id/results" element={<Results />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}
/** A student's cells after the name. */
const cells = async (code: string) => {
  const tr = (await screen.findByText(code)).closest("tr")!
  return within(tr).getAllByRole("cell").slice(1)
}

describe("percent per CLO", () => {
  it("colours a score by its distance below the pass mark of 60", async () => {
    api.classResults.mockResolvedValue([result("01", 60), result("02", 50), result("03", 49.99)])
    open("percent")
    const [pass] = await cells("01")
    const [near] = await cells("02")
    const [far] = await cells("03")
    expect([pass, near, far].map((c) => c!.textContent)).toEqual(["60", "50", "49.99"])
    expect(pass!.style.color).toBe("")
    expect(near!.style.color).toBe(TONE.warn.tx)
    expect(far!.style.color).toBe(TONE.bad.tx)
    expect(screen.getByText("ต่ำกว่าเกณฑ์ 2 คน")).toBeTruthy()
  })

  it("shows a score of 0 as 0 and no score as a dash (CR-03.1)", async () => {
    api.classResults.mockResolvedValue([result("01", 0), result("02", null)])
    open("percent")
    expect((await cells("01")).map((c) => c.textContent)).toEqual(["0", "0 / 1", "0"])
    const none = await cells("02")
    expect(none.map((c) => c.textContent)).toEqual(["—", "0 / 0", "—"])
    expect(none[0]!.style.color).toBe("")
    expect(screen.getByText("ต่ำกว่าเกณฑ์ 1 คน")).toBeTruthy()
  })
})

describe("raw scores", () => {
  it("keeps 0, blank and excused apart", async () => {
    scoresApi.grid.mockResolvedValue(
      grid([student("01", { scores: { a1: 0, a2: null, a3: "EXCUSED" } })]),
    )
    open("raw")
    expect((await cells("01")).map((c) => c.textContent)).toEqual(["0", "—", "ยกเว้น"])
  })

  it("leaves out withdrawn students (CR-05.1)", async () => {
    scoresApi.grid.mockResolvedValue(
      grid([student("01"), student("02", { status: "WITHDRAWN", scores: { a1: 15 } })]),
    )
    open("raw")
    await cells("01")
    expect(screen.queryByText("02")).toBeNull()
  })

  describe("a class over one page of the score API", () => {
    const code = (i: number) => String(i + 1).padStart(3, "0")
    const all = Array.from({ length: 401 }, (_, i) => student(code(i)))
    const page = (n: number) => grid(all.slice((n - 1) * 200, n * 200), n, all.length)

    it("shows and finds every student, in order", async () => {
      scoresApi.grid.mockImplementation(async (_id: string, n: number) => page(n))
      open("raw")
      await waitFor(() => expect(screen.getByText("401")).toBeTruthy(), { timeout: 5000 })
      const shown = [...document.querySelectorAll("td .code")].map((el) => el.textContent)
      expect(shown).toEqual(all.map((s) => s.studentCode))
      fireEvent.change(screen.getByLabelText("ค้นหานักศึกษา"), { target: { value: "401" } })
      expect(screen.getAllByRole("row")).toHaveLength(2)
    }, 20_000)

    it("a page that failed is an error, not a shorter class", async () => {
      scoresApi.grid.mockImplementation(async (_id: string, n: number) => {
        if (n === 3) throw new Error("offline")
        return page(n)
      })
      open("raw")
      expect(await screen.findByRole("alert", {}, { timeout: 5000 })).toBeTruthy()
      expect(screen.queryByText("001")).toBeNull()
    }, 20_000)
  })
})

import { cleanup, render, screen, within } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { afterEach, describe, expect, it } from "vitest"
import type { Attainment, CloAttainment } from "../dashboard/dashboard.types.ts"
import { CloAttainmentCard } from "./CloAttainmentCard.tsx"

/** CR-04: what the card says about the class; the charts themselves are not asserted. */
afterEach(cleanup)

const clo = (number: number, over: Partial<CloAttainment> = {}): CloAttainment => ({
  cloId: `c${number}`,
  number,
  description: `ข้อ ${number}`,
  target: 100,
  attainment: 100,
  status: "ACHIEVED",
  passedCount: 5,
  evaluableCount: 5,
  atRiskCount: 0,
  notEvaluatedCount: 0,
  provisionalCount: 0,
  rawMax: 50,
  ...over,
})
const unscored = (number: number) =>
  clo(number, {
    attainment: null,
    status: "NOT_EVALUATED",
    passedCount: 0,
    evaluableCount: 0,
    notEvaluatedCount: 5,
  })
/** `failed` of five students below the pass mark. */
const failing = (number: number, failed: number) =>
  clo(number, {
    attainment: ((5 - failed) / 5) * 100,
    status: "NOT_ACHIEVED",
    passedCount: 5 - failed,
    atRiskCount: failed,
  })

function show(clos: CloAttainment[], helpCount = 0) {
  const a: Attainment = {
    classTarget: 100,
    cloPassMark: 60,
    helpCount,
    clos,
    meta: { computable: true, blockers: [], teachingSignals: [] },
  }
  render(
    <MemoryRouter>
      <CloAttainmentCard a={a} courseId="k1" />
    </MemoryRouter>,
  )
}
const row = (n: number) => within(screen.getByText(`CLO ${n}`, { selector: "td *" }).closest("tr")!)
/** The header chip stands outside the table, so the rows' own words do not count. */
const inHeader = (text: string) =>
  screen.queryAllByText(text).filter((el) => !el.closest("table")).length

describe("the header's verdict on the class", () => {
  it("says everyone passed everything when every student is scored on every CLO", () => {
    show([clo(1), clo(2)])
    expect(inHeader("ทุกคนผ่านทุกข้อ")).toBe(1)
    expect(inHeader("ยังรอคะแนน")).toBe(0)
  })

  it.each([
    ["a student has no score on a CLO", clo(2, { evaluableCount: 4, notEvaluatedCount: 1 })],
    ["a CLO has no scores at all", unscored(2)],
    ["a passing score is still incomplete", clo(2, { provisionalCount: 1 })],
  ])("does not claim it while %s", (_when, second) => {
    show([clo(1), second])
    expect(inHeader("ทุกคนผ่านทุกข้อ")).toBe(0)
    expect(inHeader("ยังรอคะแนน")).toBe(1)
  })

  it("counts the students who need help, whether or not scores are missing", () => {
    show([failing(1, 2), unscored(2)], 2)
    expect(inHeader("2 คน ยังไม่ผ่านอย่างน้อย 1 CLO")).toBe(1)
    expect(inHeader("ยังรอคะแนน")).toBe(0)
  })

  it("gives no verdict before the first score", () => {
    show([unscored(1), unscored(2)])
    expect(inHeader("ทุกคนผ่านทุกข้อ") + inHeader("ยังรอคะแนน")).toBe(0)
  })
})

describe("the verdict on one CLO", () => {
  it("without scores says so, and shows a dash, not 0% (FR-84)", () => {
    show([clo(1), unscored(2)])
    expect(row(2).getByText("ยังไม่มีคะแนน")).toBeTruthy()
    expect(row(2).getByText("—")).toBeTruthy()
    expect(row(2).queryByText("0%")).toBeNull()
  })

  it("shows 0% when everyone scored failed", () => {
    show([failing(1, 5)], 5)
    expect(row(1).getByText("0%")).toBeTruthy()
    expect(row(1).getByText("ยังไม่ผ่าน 5 คน")).toBeTruthy()
  })

  it("flags a CLO more than half the class failed: 3 of 5, not 2 of 5", () => {
    show([failing(1, 3), failing(2, 2)], 3)
    expect(row(1).getByText("เกินครึ่งชั้น")).toBeTruthy()
    expect(row(2).getByText("ยังไม่ผ่าน 2 คน")).toBeTruthy()
    expect(row(2).queryByText("เกินครึ่งชั้น")).toBeNull()
  })

  it("exactly half is not more than half", () => {
    show([clo(1, { attainment: 50, passedCount: 2, evaluableCount: 4, atRiskCount: 2 })], 2)
    expect(row(1).queryByText("เกินครึ่งชั้น")).toBeNull()
  })

  it("says how many are still waiting: no score yet plus incomplete", () => {
    show([clo(1, { notEvaluatedCount: 1, provisionalCount: 2 }), clo(2)])
    expect(row(1).getByText("ยังรอคะแนน 3 คน")).toBeTruthy()
    expect(row(2).getByText("ผ่านทุกคน")).toBeTruthy()
    expect(row(2).queryByText(/ยังรอคะแนน/)).toBeNull()
  })
})

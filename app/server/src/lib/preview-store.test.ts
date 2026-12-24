import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { savePreview, takePreview } from "./preview-store.js"

beforeEach(() => void vi.useFakeTimers().setSystemTime(new Date("2026-01-01T00:00:00Z")))
afterEach(() => void vi.useRealTimers())

const save = (data: unknown = "rows") => savePreview("scores", "c1", "u1", data)
const take = (token: string) => takePreview("scores", token, "c1", "u1")

describe("import previews (FR-67)", () => {
  it("hands back the previewed rows once", () => {
    const token = save([1, 2])
    expect(take(token)).toEqual([1, 2])
    expect(take(token)).toBeNull()
  })

  it("gives every preview its own unguessable token", () => {
    const [a, b] = [save("a"), save("b")]
    expect(a).not.toBe(b)
    expect(a).toMatch(/^[\w-]{32}$/)
    expect(take(b)).toBe("b")
    expect(take(a)).toBe("a")
  })

  it.each([
    ["kind", "roster", "c1", "u1"],
    ["course", "scores", "c2", "u1"],
    ["user", "scores", "c1", "u2"],
  ])("refuses a token of another %s, and spends it", (_, kind, course, user) => {
    const token = save()
    expect(takePreview(kind, token, course, user)).toBeNull()
    expect(take(token)).toBeNull()
  })

  it("lasts just under 15 minutes", () => {
    const token = save()
    vi.advanceTimersByTime(15 * 60_000 - 1)
    expect(take(token)).toBe("rows")
  })

  it("is gone at 15 minutes", () => {
    const token = save()
    vi.advanceTimersByTime(15 * 60_000)
    expect(take(token)).toBeNull()
  })

  it("keeps at most 500, dropping the oldest first", () => {
    vi.advanceTimersByTime(60 * 60_000)
    save("flush") // expired leftovers of earlier tests leave here
    vi.advanceTimersByTime(15 * 60_000)
    const tokens = Array.from({ length: 501 }, (_, i) => save(i))
    expect(take(tokens[0]!)).toBeNull()
    expect(take(tokens[1]!)).toBe(1)
    expect(take(tokens[500]!)).toBe(500)
  })

  it("makes room by dropping expired previews before live ones", () => {
    vi.advanceTimersByTime(3 * 60 * 60_000)
    const live = save("live")
    vi.setSystemTime(Date.now() - 20 * 60_000)
    Array.from({ length: 499 }, () => save()) // newer in order, already expired below
    vi.setSystemTime(Date.now() + 20 * 60_000)
    save()
    expect(take(live)).toBe("live")
  })
})

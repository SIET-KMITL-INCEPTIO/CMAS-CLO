import { afterEach, describe, expect, it, vi } from "vitest"
import { startTokenSweep, sweepExpiredTokens } from "./token-sweep.js"

const log = { info: vi.fn(), error: vi.fn() }
const store = (n: number) => ({ deleteExpired: vi.fn(async () => n) })
afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe("sweepExpiredTokens", () => {
  it("sweeps every table as of one moment and logs counts only", async () => {
    const now = new Date("2026-12-24T00:00:00Z")
    const stores = { a: store(2), b: store(0) }
    expect(await sweepExpiredTokens(log, stores, now)).toEqual({ a: 2, b: 0 })
    expect(stores.a.deleteExpired).toHaveBeenCalledWith(now)
    expect(stores.b.deleteExpired).toHaveBeenCalledWith(now)
    expect(log.info).toHaveBeenCalledWith({ a: 2, b: 0 }, "expired tokens deleted")
  })

  it("says nothing when there was nothing to delete", async () => {
    await sweepExpiredTokens(log, { a: store(0) })
    expect(log.info).not.toHaveBeenCalled()
  })

  it("a table that fails is logged by error name and does not stop the next", async () => {
    const broken = { deleteExpired: vi.fn(async () => Promise.reject(new Error("secret row"))) }
    expect(await sweepExpiredTokens(log, { broken, b: store(1) })).toEqual({ b: 1 })
    expect(JSON.stringify(log.error.mock.calls)).not.toContain("secret row")
  })
})

describe("startTokenSweep", () => {
  it("runs at start and every 6 hours until stopped", () => {
    vi.useFakeTimers()
    const sweep = vi.fn(async () => ({}))
    const stop = startTokenSweep(log, sweep)
    expect(sweep).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(12 * 60 * 60_000)
    expect(sweep).toHaveBeenCalledTimes(3)
    stop()
    vi.advanceTimersByTime(12 * 60 * 60_000)
    expect(sweep).toHaveBeenCalledTimes(3)
  })
})

import { describe, expect, it } from "vitest"
import { thaiDateTime } from "./thai-time.js"

describe("thaiDateTime", () => {
  it("is seven hours ahead of UTC, across a day boundary", () => {
    expect(thaiDateTime(new Date("2026-12-31T17:30:00Z"))).toBe("2027-01-01 00:30")
  })
})

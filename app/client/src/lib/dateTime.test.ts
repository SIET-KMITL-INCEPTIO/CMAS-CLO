import { describe, expect, it } from "vitest"
import { formatDate, formatDateTime } from "./dateTime"

describe("formatDateTime", () => {
  it("shows a UTC timestamp in Thai time", () => {
    expect(formatDateTime("2026-12-11T08:21:00.000Z")).toBe("2026-12-11 15:21")
  })

  it("moves to the next day after 17:00 UTC", () => {
    expect(formatDate("2026-12-31T17:30:00.000Z")).toBe("2027-01-01")
  })
})

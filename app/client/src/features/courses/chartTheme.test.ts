import { describe, expect, it } from "vitest"
import { ellipsize } from "./chartTheme.ts"

describe("ellipsize", () => {
  it("leaves a name that fits alone", () => {
    expect(ellipsize("Quiz 1", 6)).toBe("Quiz 1")
    expect(ellipsize("", 5)).toBe("")
  })

  it("cuts to the limit, the ellipsis included, with no space before it", () => {
    expect(ellipsize("Session 01: SQL", 9)).toBe("Session…")
    expect(ellipsize("abcdef", 4)).toBe("abc…")
  })

  it("never separates a Thai vowel or tone mark from its consonant", () => {
    // ที่ · นี่ · นั้ น: a slice() by code unit would leave a bare "ท" or a lone mark.
    expect(ellipsize("ที่นี่นั้น", 3)).toBe("ที่นี่…")
    expect(ellipsize("ผู้เรียนรู้", 2)).toBe("ผู้…")
  })
})

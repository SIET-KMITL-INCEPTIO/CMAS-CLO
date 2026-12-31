import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { InlineNumber } from "./InlineNumber.tsx"

afterEach(cleanup)

const box = () => screen.getByLabelText<HTMLInputElement>("น้ำหนัก")

/** The box with a page around it: `setValue` is the page's value catching up. */
function setup(
  value: number | null,
  onSave = vi.fn<(v: number) => Promise<unknown>>().mockResolvedValue(null),
) {
  const ui = (v: number | null) => <InlineNumber value={v} label="น้ำหนัก" onSave={onSave} />
  const { rerender } = render(ui(value))
  return { onSave, setValue: (v: number | null) => rerender(ui(v)) }
}

const type = (text: string) => {
  act(() => box().focus())
  fireEvent.change(box(), { target: { value: text } })
}
/** Leaves the box and lets the save settle. */
const leave = () => act(async () => box().blur())
const press = (key: string) => act(async () => void fireEvent.keyDown(box(), { key }))

describe("InlineNumber saving", () => {
  it("leaving the box saves the typed number once", async () => {
    const { onSave } = setup(40)
    type("50")
    await leave()
    expect(onSave.mock.calls).toEqual([[50]])
  })

  it("Enter saves exactly once, also when focus leaves later", async () => {
    const { onSave } = setup(40)
    type("50")
    await press("Enter")
    act(() => box().focus())
    await leave()
    expect(onSave.mock.calls).toEqual([[50]])
  })

  it("Escape saves nothing and puts the saved value back", async () => {
    const { onSave } = setup(40)
    type("50")
    await press("Escape")
    expect(onSave).not.toHaveBeenCalled()
    expect(box().value).toBe("40")
  })

  it("an edit after Escape still saves", async () => {
    const { onSave } = setup(40)
    type("50")
    await press("Escape")
    type("60")
    await leave()
    expect(onSave.mock.calls).toEqual([[60]])
  })

  it.each([null, 40])("0 is a real number: typed over %s it is saved", async (from) => {
    const { onSave } = setup(from)
    type("0")
    await leave()
    expect(onSave.mock.calls).toEqual([[0]])
  })

  it.each(["", "  ", "101", "-1", "1,5"])(
    "%j is not saved and the saved value returns",
    async (t) => {
      const { onSave } = setup(40)
      type(t)
      expect(box().getAttribute("aria-invalid")).toBe("true")
      await leave()
      expect(onSave).not.toHaveBeenCalled()
      expect(box().value).toBe("40")
    },
  )

  it("an empty box left empty stays empty, never 0", async () => {
    const { onSave } = setup(null)
    type("5")
    type("")
    await leave()
    expect(onSave).not.toHaveBeenCalled()
    expect(box().value).toBe("")
  })

  it.each(["40", "40.0"])("%s over 40 is unchanged, so not saved", async (t) => {
    const { onSave } = setup(40)
    type(t)
    await leave()
    expect(onSave).not.toHaveBeenCalled()
    expect(box().value).toBe("40")
  })
})

describe("InlineNumber after a save", () => {
  it("keeps the typed number until the page's value catches up", async () => {
    const { setValue } = setup(40)
    type("50")
    await leave()
    expect(box().value).toBe("50")
    setValue(50)
    expect(box().value).toBe("50")
  })

  it("shows the real value when something else sets it back to the old one", async () => {
    const { setValue } = setup(40)
    type("50")
    await leave()
    setValue(50)
    setValue(40)
    expect(box().value).toBe("40")
  })

  it("a refused save shows the old value", async () => {
    setup(
      40,
      vi.fn(() => Promise.reject(new Error("ไม่ได้"))),
    )
    type("50")
    await leave()
    expect(box().value).toBe("40")
  })

  it("typing the old number back before the page catches up saves it", async () => {
    const { onSave } = setup(40)
    type("50")
    await leave()
    type("40")
    await leave()
    expect(onSave.mock.calls).toEqual([[50], [40]])
    expect(box().value).toBe("40")
  })
})

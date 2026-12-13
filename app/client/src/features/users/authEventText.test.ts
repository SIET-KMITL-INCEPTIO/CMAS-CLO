import { describe, expect, it } from "vitest"
import { detailText } from "./authEventText.ts"

describe("detailText", () => {
  it("puts the stored codes into Thai", () => {
    expect(detailText("ROLE_SET", "INSTRUCTOR -> ADMIN")).toBe("ผู้สอน → ผู้ดูแลระบบ")
    expect(detailText("CREATE", "INSTRUCTOR")).toBe("ผู้สอน")
    expect(detailText("EDIT", "name")).toBe("ชื่อ")
    expect(detailText("ACTIVATE", "approved")).toBe("อนุมัติบัญชี")
  })

  it("leaves other details as stored", () => {
    expect(detailText("LOGIN", "เข้าสู่ระบบด้วยลิงก์อีเมล")).toBe("เข้าสู่ระบบด้วยลิงก์อีเมล")
    expect(detailText("LOGOUT", null)).toBeNull()
  })
})

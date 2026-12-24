import { describe, expect, it } from "vitest"
import {
  BadRequestError,
  BusinessRuleError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "./errors.js"

describe("service errors", () => {
  it.each([
    [new BadRequestError("x"), 400, "BadRequestError"],
    [new ForbiddenError(), 403, "ForbiddenError"],
    [new NotFoundError(), 404, "NotFoundError"],
    [new ConflictError(), 409, "ConflictError"],
    [new BusinessRuleError("x"), 422, "BusinessRuleError"],
  ])("%s answers with its status and keeps its name", (err, status, name) => {
    expect(err.statusCode).toBe(status)
    expect(err.name).toBe(name)
  })

  it("has a message to show when the caller gives none (NFR-10)", () => {
    expect(new ForbiddenError().message).toMatch(/สิทธิ์/)
    expect(new NotFoundError().message).toMatch(/ไม่พบ/)
    expect(new ConflictError().message).toMatch(/โหลดใหม่/)
  })

  it("carries what the caller needs to fix it", () => {
    const rows = [{ id: "s1" }]
    expect(new ConflictError("x", rows).errors).toBe(rows)
    expect(new BusinessRuleError("x", rows).errors).toBe(rows)
  })
})

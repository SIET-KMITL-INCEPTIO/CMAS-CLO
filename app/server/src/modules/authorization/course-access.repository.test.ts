import { Prisma } from "@prisma/client"
import { beforeEach, describe, expect, it, vi } from "vitest"

const prisma = vi.hoisted(() => ({
  course: { findFirst: vi.fn() },
  $queryRaw: vi.fn(async (..._args: unknown[]): Promise<unknown[]> => []),
}))
vi.mock("../../db/prisma.js", () => ({ prisma }))

import { CourseAccessRepository } from "./course-access.repository.js"

/** The two lookups behind every course-scoped request: who may see a course, and which course a leaf row is in. */
const repo = new CourseAccessRepository()
beforeEach(() => vi.clearAllMocks())

describe("isVisible", () => {
  it("an ADMIN is matched on the course id alone", async () => {
    prisma.course.findFirst.mockResolvedValue({ id: "c1" })
    expect(await repo.isVisible("c1", "u1", true)).toBe(true)
    expect(prisma.course.findFirst.mock.calls[0]![0].where).toEqual({ id: "c1" })
  })

  it("anyone else needs a CourseInstructor row for their own id", async () => {
    prisma.course.findFirst.mockResolvedValue(null)
    expect(await repo.isVisible("c1", "u1", false)).toBe(false)
    expect(prisma.course.findFirst.mock.calls[0]![0].where).toEqual({
      id: "c1",
      instructors: { some: { userId: "u1" } },
    })
  })
})

describe("scopeOf", () => {
  const flat = () => {
    const [strings, ...values] = prisma.$queryRaw.mock.calls[0]!
    return Prisma.sql(strings as TemplateStringsArray, ...(values as Prisma.Sql[]))
  }

  it.each([
    ["courseId", '"Course"'],
    ["cloId", '"CLO"'],
    ["activityId", '"Activity"'],
    ["studentId", '"Student"'],
    ["uploadId", '"ScoreUploadLog"'],
    ["objectiveId", '"BehavioralObjective"'],
  ] as const)("%s is looked up in its own table, ids bound as values", async (param, table) => {
    prisma.$queryRaw.mockResolvedValueOnce([{ courseId: "c9", teaches: true }])
    expect(await repo.scopeOf(param, "row-1", "u1")).toEqual({ courseId: "c9", teaches: true })
    expect(flat().sql).toContain(`FROM ${table}`)
    expect(flat().sql).not.toContain("row-1")
    expect(flat().values).toEqual(["u1", "row-1"])
  })

  it("a row that does not exist gives null, never a guess", async () => {
    expect(await repo.scopeOf("cloId", "nope", "u1")).toBeNull()
  })
})

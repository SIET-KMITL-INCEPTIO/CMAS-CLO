/** Issue #176: only rows past their expiry go; a revoked but unexpired one stays (S-2). */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { prisma } from "../../db/prisma.js"
import {
  courseBody,
  RUN_DB_TESTS,
  setupFixture,
  TEST_DOMAIN,
  type Fixture,
} from "../../test/db-fixture.js"
import { sweepExpiredTokens } from "./token-sweep.js"

describe.skipIf(!RUN_DB_TESTS)("token sweep", () => {
  let f: Fixture
  beforeAll(async () => {
    f = await setupFixture()
  })
  afterAll(async () => {
    await prisma.emailVerificationToken.deleteMany({ where: { email: { endsWith: TEST_DOMAIN } } })
    await f.close()
  })

  it("deletes expired refresh tokens, email links and Excel links, and nothing else", async () => {
    const userId = f.users.teacherA.id
    const res = await f.call("teacherA", {
      method: "POST",
      url: "/api/v1/courses",
      payload: courseBody("TEST-SWEEP"),
    })
    const courseId = res.json().data.id as string
    const past = new Date(Date.now() - 60_000)
    // CHECK in the database: a token expires after it was made.
    const createdAt = new Date(Date.now() - 120_000)
    const future = new Date(Date.now() + 60_000)
    const email = `sweep${TEST_DOMAIN}`
    const h = (s: string) => `sweep-${userId}-${s}`

    await prisma.refreshToken.createMany({
      data: [
        { userId, familyId: "f", tokenHash: h("old"), expiresAt: past, createdAt },
        { userId, familyId: "f", tokenHash: h("live"), expiresAt: future },
        { userId, familyId: "f", tokenHash: h("revoked"), expiresAt: future, revokedAt: past },
      ],
    })
    await prisma.emailVerificationToken.createMany({
      data: [
        { email, tokenHash: h("old"), expiresAt: past, createdAt },
        { email, tokenHash: h("live"), expiresAt: future },
      ],
    })
    await prisma.excelLink.createMany({
      data: [
        { userId, courseId, tokenHash: h("old"), expiresAt: past, createdAt },
        { userId, courseId, tokenHash: h("live"), expiresAt: future },
      ],
    })

    const log = { info: vi.fn(), error: vi.fn() }
    const deleted = await sweepExpiredTokens(log)
    expect(log.error).not.toHaveBeenCalled()
    for (const n of Object.values(deleted)) expect(n).toBeGreaterThanOrEqual(1)

    const select = { tokenHash: true } as const
    const where = { tokenHash: { startsWith: `sweep-${userId}-` } }
    const left = await Promise.all([
      prisma.refreshToken.findMany({ where, select, orderBy: { tokenHash: "asc" } }),
      prisma.emailVerificationToken.findMany({ where, select }),
      prisma.excelLink.findMany({ where, select }),
    ])
    expect(left.map((rows) => rows.map((r) => r.tokenHash))).toEqual([
      [h("live"), h("revoked")],
      [h("live")],
      [h("live")],
    ])
  })
})

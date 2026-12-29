/**
 * NFR-08 · ST-NFR-04: a student's name or code must not reach the application
 * log. The roster search puts either one in the query string (?q=), and the
 * request log is where a URL ends up. No database is needed here; the flows that
 * write are in log-privacy.db.test.ts.
 */
import { describe, expect, it } from "vitest"
import { buildApp, loggerOptions } from "./app.js"

describe("request log", () => {
  it("records the path but never the query string", async () => {
    const lines: string[] = []
    const app = await buildApp({
      logger: { ...loggerOptions, level: "trace", stream: { write: (l) => void lines.push(l) } },
      extraRoutes: async (api) => {
        api.get("/probe", { config: { access: "public" } }, async () => ({}))
      },
    })

    await app.inject({ url: "/api/v1/probe?q=6601234567" })
    await app.inject({ url: `/api/v1/probe?q=${encodeURIComponent("สมชาย ใจดี")}` })
    await app.inject({ url: "/api/v1/nothing-here?q=6601234567" })
    await app.close()

    const log = lines.join("")
    expect(log).toContain('"/api/v1/probe"')
    expect(log).not.toContain("6601234567")
    expect(log).not.toContain(encodeURIComponent("สมชาย"))
  })
})

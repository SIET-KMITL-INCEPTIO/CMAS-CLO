import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { FastifyInstance } from "fastify"
import {
  buildAppWithRoutes,
  isWrite,
  samples,
  urlOf,
  type SampleIds,
  type TableRoute,
} from "./route-table.js"

/** The whole-system tests loop over the samples: one missing is a route nobody tests. */
const ids = new Proxy({} as SampleIds, { get: (_, name) => String(name) })
const table = samples(ids)
let app: FastifyInstance
let routes: TableRoute[]

beforeAll(async () => {
  ;({ app, routes } = await buildAppWithRoutes())
})
afterAll(async () => app.close())

describe("route table", () => {
  it("has a sample for every registered route, and none for a route that is gone", () => {
    expect(Object.keys(table).sort()).toEqual(routes.map((r) => r.key).sort())
  })

  it("says for every write what its body is: JSON, a file, or none", () => {
    const unclear = routes.filter((r) => {
      const s = table[r.key]!
      return [s.json, s.file, s.noBody].filter(Boolean).length !== (isWrite(r) ? 1 : 0)
    })
    expect(unclear.map((r) => r.key)).toEqual([])
  })

  it("has an id for every path parameter", () => {
    for (const r of routes) expect(urlOf(r, table[r.key]!, ids)).not.toContain(":")
  })
})

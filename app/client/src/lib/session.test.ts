import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { useAuthStore } from "../features/auth/useAuthStore.ts"
import type { Me } from "../types/user.types.ts"
import { QueryClient } from "@tanstack/react-query"
import { NETWORK_STATUS, apiClient, refreshSession } from "./apiClient.ts"
import { endSession, resumeSession, watchSession } from "./session.ts"

/**
 * A reload resumes the session from the refresh cookie (S-2). The refresh
 * answer carries the live account, so the page starts after one round trip,
 * not two (NFR-01); an older server that sends the token alone still works.
 */
const fetchMock = vi.fn<typeof fetch>()
const ME: Me = {
  id: "u1",
  email: "somchai@kmitl.ac.th",
  name: "สมชาย",
  role: "INSTRUCTOR",
  status: "ACTIVE",
  courseCount: 2,
}
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })
const paths = () => fetchMock.mock.calls.map(([url]) => new URL(String(url)).pathname)

beforeEach(async () => {
  // refreshSession is single-flight and frees itself on the next tick (apiClient.ts).
  await new Promise((r) => setTimeout(r, 0))
  fetchMock.mockReset()
  vi.stubGlobal("fetch", fetchMock)
  useAuthStore.setState({ status: "checking", me: null, accessToken: null })
})
afterEach(() => vi.unstubAllGlobals())

describe("resumeSession", () => {
  it("signs in from the refresh answer alone, without asking GET /auth/me", async () => {
    fetchMock.mockResolvedValueOnce(json(200, { data: { accessToken: "at", user: ME } }))
    await resumeSession()
    expect(paths()).toEqual(["/api/v1/auth/refresh"])
    expect(useAuthStore.getState()).toMatchObject({ status: "in", me: ME, accessToken: "at" })
  })

  it("asks GET /auth/me when the refresh answer has no account", async () => {
    fetchMock
      .mockResolvedValueOnce(json(200, { data: { accessToken: "at" } }))
      .mockResolvedValueOnce(json(200, { data: ME }))
    await resumeSession()
    expect(paths()).toEqual(["/api/v1/auth/refresh", "/api/v1/auth/me"])
    expect(useAuthStore.getState()).toMatchObject({ status: "in", me: ME })
  })

  it("signs out when the cookie is refused", async () => {
    fetchMock.mockResolvedValueOnce(json(401, { message: "x" }))
    await resumeSession()
    expect(useAuthStore.getState()).toMatchObject({ status: "out", me: null, accessToken: null })
  })
})

describe("no answer is not a refusal (#174)", () => {
  it.each([
    ["the network is down", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["the server is failing", () => Promise.resolve(json(503, { message: "x" }))],
    ["there were too many requests", () => Promise.resolve(json(429, { message: "x" }))],
    ["a proxy answers with a page", () => Promise.resolve(new Response("<html>"))],
  ])("%s: a reload keeps the session and can be tried again", async (_n, reply) => {
    fetchMock.mockImplementationOnce(reply)
    await resumeSession()
    expect(useAuthStore.getState().status).toBe("unreachable")

    await new Promise((r) => setTimeout(r, 0))
    fetchMock.mockResolvedValueOnce(json(200, { data: { accessToken: "at", user: ME } }))
    await resumeSession()
    expect(useAuthStore.getState()).toMatchObject({ status: "in", me: ME })
  })

  it("keeps the reason, so a busy server is not reported as a broken connection", async () => {
    fetchMock.mockResolvedValueOnce(json(503, { message: "ระบบไม่ว่างชั่วคราว" }))
    await resumeSession()
    expect(useAuthStore.getState().problem).toMatchObject({
      status: 503,
      message: "ระบบไม่ว่างชั่วคราว",
    })
  })

  it("a page call whose refresh gets no answer fails as offline, still signed in", async () => {
    useAuthStore.setState({ status: "in", me: ME, accessToken: "old" })
    fetchMock.mockResolvedValueOnce(json(401, {})).mockRejectedValueOnce(new TypeError("x"))
    await expect(apiClient.get("/courses")).rejects.toMatchObject({ status: NETWORK_STATUS })
    expect(useAuthStore.getState()).toMatchObject({ status: "in", me: ME })
  })

  it("a page call whose refresh is refused signs out", async () => {
    useAuthStore.setState({ status: "in", me: ME, accessToken: "old" })
    fetchMock.mockImplementation(async () => json(401, {}))
    await expect(apiClient.get("/courses")).rejects.toMatchObject({ status: 401 })
    expect(paths()).toEqual(["/api/v1/courses", "/api/v1/auth/refresh"])
    expect(useAuthStore.getState().status).toBe("out")
  })
})

describe("several tabs, one cookie (#174)", () => {
  it("refreshes only in its turn, so two tabs never send the same cookie", async () => {
    const order: string[] = []
    // Another tab holds the lock until `release` is called.
    let release = () => {}
    const other = new Promise<void>((r) => (release = r))
    const request = vi.fn(async (_name: string, run: () => Promise<unknown>) => {
      await other
      return run()
    })
    vi.stubGlobal("navigator", { locks: { request } })
    fetchMock.mockImplementationOnce(async () => {
      order.push("fetch")
      return json(200, { data: { accessToken: "at", user: ME } })
    })
    const mine = refreshSession()
    await new Promise((r) => setTimeout(r, 5))
    order.push("other tab done")
    release()
    expect(await mine).toEqual({ me: ME })
    expect(order).toEqual(["other tab done", "fetch"])
    expect(request).toHaveBeenCalledWith("cmas-refresh", expect.any(Function))
  })
})

describe("watchSession: loaded data goes with the session (#174)", () => {
  const setup = () => {
    const queryClient = new QueryClient()
    const stop = watchSession(queryClient)
    useAuthStore.setState({ status: "in", me: ME, accessToken: "at" })
    queryClient.setQueryData(["courses"], ["secret"])
    return { stop, data: () => queryClient.getQueryData(["courses"]) }
  }

  it("on sign-out, with an expired token too: it refreshes to revoke the cookie", async () => {
    const { stop, data } = setup()
    fetchMock
      .mockResolvedValueOnce(json(401, {}))
      .mockResolvedValueOnce(json(200, { data: { accessToken: "new", user: ME } }))
      .mockResolvedValueOnce(json(200, { data: { loggedOut: true } }))
    await endSession()
    expect(paths().at(-1)).toBe("/api/v1/auth/logout")
    expect(paths()).toHaveLength(3)
    expect(data()).toBeUndefined()
    stop()
  })

  it("when the server refuses the refresh", async () => {
    const { stop, data } = setup()
    fetchMock.mockImplementation(async () => json(401, {}))
    await apiClient.get("/courses").catch(() => undefined)
    expect(data()).toBeUndefined()
    stop()
  })

  it("when another tab signs out", async () => {
    const { stop, data } = setup()
    const tab = new BroadcastChannel("cmas-session")
    tab.postMessage("signed-out")
    await vi.waitFor(() => expect(useAuthStore.getState().status).toBe("out"))
    expect(data()).toBeUndefined()
    tab.close()
    stop()
  })

  it("when another account took the session over in another tab", async () => {
    const { stop, data } = setup()
    const other = { ...ME, id: "u2" }
    fetchMock.mockResolvedValueOnce(json(200, { data: { accessToken: "at2", user: other } }))
    await refreshSession()
    expect(useAuthStore.getState()).toMatchObject({ me: other, accessToken: "at2" })
    expect(data()).toBeUndefined()
    stop()
  })

  it("but not while the server merely cannot be reached", async () => {
    const { stop, data } = setup()
    fetchMock.mockRejectedValue(new TypeError("x"))
    await apiClient.get("/courses").catch(() => undefined)
    expect(data()).toEqual(["secret"])
    stop()
  })
})

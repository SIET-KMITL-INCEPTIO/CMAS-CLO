import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError, apiClient, messageFor, NETWORK_MESSAGE, NETWORK_STATUS } from "./apiClient.ts"
import { errorText } from "./errorText.ts"
import { useAuthStore } from "../features/auth/useAuthStore.ts"
import type { Me } from "../types/user.types.ts"

/**
 * #69 · NFR-10: whatever goes wrong, the user reads Thai and what to do next —
 * never the browser's "Failed to fetch".
 */
const fetchMock = vi.fn<typeof fetch>()
beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal("fetch", fetchMock)
})
afterEach(() => vi.unstubAllGlobals())

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })

/** The error a call ends in, so a test can look at it without try/catch. */
const failure = (p: Promise<unknown>) =>
  p.then(
    () => {
      throw new Error("expected the call to fail")
    },
    (e: unknown) => e,
  )

describe("no reply at all (offline, server down)", () => {
  it.each(["get", "post", "put", "patch", "delete"] as const)(
    "%s: a Thai ApiError with status 0, not the browser's English",
    async (method) => {
      fetchMock.mockRejectedValue(new TypeError("Failed to fetch"))
      const err = await failure(
        method === "get" || method === "delete"
          ? apiClient[method]("/courses")
          : apiClient[method]("/courses", { a: 1 }),
      )
      expect(err).toBeInstanceOf(ApiError)
      expect(err).toMatchObject({ status: NETWORK_STATUS, message: NETWORK_MESSAGE })
      expect((err as Error).message).not.toMatch(/fetch/i)
    },
  )

  it("an upload and a download say the same", async () => {
    fetchMock.mockRejectedValue(new TypeError("NetworkError when attempting to fetch resource."))
    const file = new File(["x"], "scores.xlsx")
    expect(await failure(apiClient.upload("/import", file))).toMatchObject({
      message: NETWORK_MESSAGE,
    })
    expect(await failure(apiClient.download("/export"))).toMatchObject({
      message: NETWORK_MESSAGE,
    })
  })

  it("a download whose body breaks off half way says the same", async () => {
    const res = new Response("x", { status: 200 })
    vi.spyOn(res, "blob").mockRejectedValue(new TypeError("network error"))
    fetchMock.mockResolvedValue(res)
    expect(await failure(apiClient.download("/export"))).toMatchObject({
      message: NETWORK_MESSAGE,
    })
  })

  it("a cancelled request stays a cancel, so nothing is shown for it", async () => {
    const abort = new DOMException("The operation was aborted.", "AbortError")
    fetchMock.mockRejectedValue(abort)
    expect(await failure(apiClient.get("/courses"))).toBe(abort)
  })

  it("the page-level text agrees, for apiClient and for a raw fetch", () => {
    expect(errorText(new ApiError(NETWORK_STATUS, NETWORK_MESSAGE))).toBe(NETWORK_MESSAGE)
    expect(errorText(new TypeError("Failed to fetch"))).toBe(NETWORK_MESSAGE)
  })
})

describe("a reply", () => {
  it("gives the data of the envelope", async () => {
    fetchMock.mockResolvedValue(json(200, { data: { id: "k1" } }))
    expect(await apiClient.get("/courses/k1")).toEqual({ id: "k1" })
  })

  it("keeps the server's own Thai message", async () => {
    fetchMock.mockResolvedValue(json(422, { message: "น้ำหนักรวมเกิน 100%", errors: { w: 1 } }))
    expect(await failure(apiClient.post("/x", {}))).toMatchObject({
      status: 422,
      message: "น้ำหนักรวมเกิน 100%",
      errors: { w: 1 },
    })
  })

  it("falls back to Thai when the reply has no message (a proxy's page)", async () => {
    fetchMock.mockResolvedValue(new Response("<html>Bad Gateway</html>", { status: 502 }))
    expect(await failure(apiClient.get("/x"))).toMatchObject({
      status: 502,
      message: messageFor(502),
    })
  })
})

describe("an expired access token (S-2)", () => {
  const ME: Me = {
    id: "u1",
    email: "somchai@example.com",
    name: "สมชาย",
    role: "INSTRUCTOR",
    status: "ACTIVE",
    courseCount: 2,
  }
  /** Path and token of every request, in order. */
  const sent = () =>
    fetchMock.mock.calls.map(([url, init]) => [
      new URL(String(url)).pathname.replace("/api/v1", ""),
      new Headers(init?.headers).get("Authorization"),
    ])
  const isRefresh = (url: Parameters<typeof fetch>[0]) => String(url).endsWith("/auth/refresh")

  beforeEach(async () => {
    // refreshSession is single-flight and frees itself on the next tick (apiClient.ts).
    await new Promise((r) => setTimeout(r, 0))
    useAuthStore.setState({ status: "in", me: ME, accessToken: "old" })
  })

  it("two requests that 401 together share one refresh and retry with the new token", async () => {
    fetchMock.mockImplementation(async (url, init) => {
      if (isRefresh(url)) return json(200, { data: { accessToken: "new", user: ME } })
      const fresh = new Headers(init?.headers).get("Authorization") === "Bearer new"
      return fresh ? json(200, { data: String(url).split("/").at(-1) }) : json(401, {})
    })
    expect(await Promise.all([apiClient.get("/courses"), apiClient.get("/terms")])).toEqual([
      "courses",
      "terms",
    ])
    expect(sent().filter(([path]) => path === "/auth/refresh")).toHaveLength(1)
    expect(sent()).toHaveLength(5)
    expect(sent().slice(-2)).toEqual(
      expect.arrayContaining([
        ["/courses", "Bearer new"],
        ["/terms", "Bearer new"],
      ]),
    )
  })

  it("a retry that 401s again fails instead of refreshing for ever", async () => {
    fetchMock.mockImplementation(async (url) =>
      isRefresh(url) ? json(200, { data: { accessToken: "new", user: ME } }) : json(401, {}),
    )
    expect(await failure(apiClient.get("/courses"))).toMatchObject({ status: 401 })
    expect(sent().map(([path]) => path)).toEqual(["/courses", "/auth/refresh", "/courses"])
  })

  it.each(["/auth/google", "/auth/email-link", "/auth/email-link/verify"])(
    "%s: a 401 is a refused sign-in, not an expired session",
    async (path) => {
      fetchMock.mockImplementation(async () => json(401, { message: "ไม่สำเร็จ" }))
      expect(await failure(apiClient.post(path, {}))).toMatchObject({
        status: 401,
        message: "ไม่สำเร็จ",
      })
      expect(sent().map(([p]) => p)).toEqual([path])
    },
  )

  it("a refresh that says 200 without a token fails the call as a 502, still signed in", async () => {
    fetchMock.mockImplementation(async (url) =>
      isRefresh(url) ? json(200, { data: {} }) : json(401, {}),
    )
    expect(await failure(apiClient.get("/courses"))).toMatchObject({
      status: 502,
      message: messageFor(502),
    })
    expect(useAuthStore.getState()).toMatchObject({ status: "in", me: ME })
  })
})

describe("the name of a downloaded file", () => {
  const savedAs = async (disposition?: string) => {
    let name = ""
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      name = this.download
    })
    fetchMock.mockResolvedValue(
      new Response("x", { headers: disposition ? { "Content-Disposition": disposition } : {} }),
    )
    await apiClient.download("/export", "fallback.xlsx")
    return name
  }
  afterEach(() => vi.restoreAllMocks())

  it("is the Thai one from filename*, before the ASCII copy", async () => {
    const thai = encodeURIComponent("คะแนน กลางภาค.xlsx")
    expect(await savedAs(`attachment; filename="_____.xlsx"; filename*=UTF-8''${thai}`)).toBe(
      "คะแนน กลางภาค.xlsx",
    )
  })

  it("is the ASCII copy when filename* is malformed: the file is still saved", async () => {
    expect(await savedAs(`attachment; filename="scores.xlsx"; filename*=UTF-8''%E0%B8`)).toBe(
      "scores.xlsx",
    )
    expect(await savedAs("attachment; filename*=UTF-8''100%.xlsx")).toBe("fallback.xlsx")
  })

  it("is the caller's when the server names none", async () => {
    expect(await savedAs()).toBe("fallback.xlsx")
  })
})

describe("an error whose body is not JSON", () => {
  it.each([400, 403, 404, 500])("%i: still says in Thai what to do next", async (status) => {
    fetchMock.mockImplementation(async () => new Response("<html>nginx</html>", { status }))
    for (const call of [apiClient.get("/x"), apiClient.download("/x")]) {
      const err = await failure(call)
      expect(err).toMatchObject({ status })
      expect(errorText(err)).toMatch(/[ก-๙].* — [ก-๙]/)
      expect(errorText(err)).not.toMatch(/html|nginx|JSON/i)
    }
  })
})

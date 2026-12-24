import type { FastifyReply, FastifyRequest } from "fastify"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { clearRefreshCookie, readCookie, REFRESH_COOKIE, setRefreshCookie } from "./cookie.js"

const env = vi.hoisted(() => ({ NODE_ENV: "development" }))
vi.mock("./env.js", () => ({ env }))

const request = (cookie?: string) => ({ headers: { cookie } }) as unknown as FastifyRequest

/** The Set-Cookie header a call writes, split into its `;` parts. */
function written(write: (reply: FastifyReply) => void) {
  const header = vi.fn<(name: string, value: string) => void>()
  write({ header } as unknown as FastifyReply)
  expect(header).toHaveBeenCalledTimes(1)
  const [name, value] = header.mock.calls[0]!
  expect(name).toBe("Set-Cookie")
  return value.split("; ")
}

describe("readCookie", () => {
  it("finds the named cookie among others, spaces or not", () => {
    expect(readCookie(request("a=1; cmas_rt=tok;b=2"), "cmas_rt")).toBe("tok")
    expect(readCookie(request("a=1;  b=2 "), "b")).toBe("2")
  })

  it("decodes the value and keeps any = inside it", () => {
    expect(readCookie(request("t=a%3Bb%20c"), "t")).toBe("a;b c")
    expect(readCookie(request("t=abc==.x"), "t")).toBe("abc==.x")
  })

  it("is undefined with no cookie header or no cookie of that exact name", () => {
    expect(readCookie(request(), "cmas_rt")).toBeUndefined()
    expect(readCookie(request("cmas_rt=%"), "cmas_rt")).toBeUndefined() // malformed: 401, not 500
    expect(readCookie(request("xcmas_rt=1; cmas_rt2=2"), "cmas_rt")).toBeUndefined()
  })
})

describe("the refresh cookie", () => {
  beforeEach(() => {
    env.NODE_ENV = "development"
  })

  it("is httpOnly, same-site, limited to the auth routes and expires", () => {
    const parts = written((r) => setRefreshCookie(r, "a b;c", 600))
    expect(parts).toEqual([
      `${REFRESH_COOKIE}=a%20b%3Bc`,
      "HttpOnly",
      "SameSite=Strict",
      "Path=/api/v1/auth",
      "Max-Age=600",
    ])
  })

  it("is also Secure in production", () => {
    env.NODE_ENV = "production"
    expect(written((r) => setRefreshCookie(r, "t", 1))).toContain("Secure")
  })

  it("round-trips through readCookie", () => {
    const [pair] = written((r) => setRefreshCookie(r, "x=y; z", 60))
    expect(readCookie(request(pair), REFRESH_COOKIE)).toBe("x=y; z")
  })

  it("is cleared by an empty, already expired cookie on the same path", () => {
    expect(written(clearRefreshCookie)).toEqual([
      `${REFRESH_COOKIE}=`,
      "HttpOnly",
      "SameSite=Strict",
      "Path=/api/v1/auth",
      "Max-Age=0",
    ])
  })
})

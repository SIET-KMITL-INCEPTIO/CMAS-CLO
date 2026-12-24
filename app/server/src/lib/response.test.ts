import { describe, expect, it, vi } from "vitest"
import type { FastifyReply } from "fastify"
import {
  BAD_INPUT,
  badRequest,
  conflict,
  created,
  file,
  forbidden,
  NOT_ALLOWED,
  NOT_FOUND,
  notFound,
  ok,
  SERVER_FAULT,
  serverError,
  SIGN_IN_AGAIN,
  unauthorized,
  unprocessable,
} from "./response.js"

/**
 * Minimal stand-in for FastifyReply: status() returns `this` so the fluent
 * .status().send() chain works, and send() records what was written.
 */
function mockReply() {
  const reply = {
    statusCode: 0,
    body: undefined as unknown,
    status(code: number) {
      reply.statusCode = code
      return reply
    },
    send: vi.fn((payload: unknown) => {
      reply.body = payload
      return reply
    }),
  }
  return reply as unknown as FastifyReply & typeof reply
}

describe("response helpers", () => {
  it("ok() sends 200 with a success envelope", () => {
    const reply = mockReply()
    ok(reply, { id: "clo_1" })

    expect(reply.statusCode).toBe(200)
    expect(reply.body).toEqual({ success: true, data: { id: "clo_1" } })
  })

  it("created() sends 201 with a success envelope", () => {
    const reply = mockReply()
    created(reply, { id: "clo_2" })

    expect(reply.statusCode).toBe(201)
    expect(reply.body).toEqual({ success: true, data: { id: "clo_2" } })
  })

  it("badRequest() sends 400 and carries the validation errors", () => {
    const reply = mockReply()
    badRequest(reply, { number: ["Required"] })

    expect(reply.statusCode).toBe(400)
    expect(reply.body).toEqual({
      success: false,
      message: BAD_INPUT,
      errors: { number: ["Required"] },
    })
  })

  it.each([
    ["unauthorized", unauthorized, 401, SIGN_IN_AGAIN],
    ["forbidden", forbidden, 403, NOT_ALLOWED],
    ["notFound", notFound, 404, NOT_FOUND],
    ["serverError", serverError, 500, SERVER_FAULT],
  ] as const)("%s() defaults to %i with its documented message", (_name, fn, code, message) => {
    const reply = mockReply()
    fn(reply)

    expect(reply.statusCode).toBe(code)
    expect(reply.body).toEqual({ success: false, message })
  })

  it("allows overriding the default message", () => {
    const reply = mockReply()
    notFound(reply, "CLO not found")

    expect(reply.body).toEqual({ success: false, message: "CLO not found" })
  })

  it("never leaks a data key on error responses", () => {
    const reply = mockReply()
    forbidden(reply)

    expect(reply.body).not.toHaveProperty("data")
  })
})

describe("meta, conflicts and downloads", () => {
  it.each([
    ["ok", ok],
    ["created", created],
  ])("%s() carries meta when there is some", (_name, fn) => {
    const reply = mockReply()
    fn(reply, [], { total: 3 })
    expect(reply.body).toEqual({ success: true, data: [], meta: { total: 3 } })
  })

  it("conflict() sends 409 with its message", () => {
    const reply = mockReply()
    conflict(reply, "ซ้ำ")
    expect(reply.statusCode).toBe(409)
    expect(reply.body).toEqual({ success: false, message: "ซ้ำ" })
  })

  it("unprocessable() sends 422, with errors only when given", () => {
    const reply = mockReply()
    unprocessable(reply, "ติดกฎ", ["row 1"])
    expect(reply.statusCode).toBe(422)
    expect(reply.body).toEqual({ success: false, message: "ติดกฎ", errors: ["row 1"] })
    unprocessable(reply, "ติดกฎ")
    expect(reply.body).toEqual({ success: false, message: "ติดกฎ" })
  })

  it("file() downloads with an ASCII fallback name and the real name beside it", () => {
    const headers: Record<string, string> = {}
    const reply = Object.assign(mockReply(), {
      header(name: string, value: string) {
        headers[name] = value
        return reply
      },
    })
    const buffer = Buffer.from("x")
    file(reply, buffer, 'คะแนน "1".xlsx', "application/test")
    expect(reply.statusCode).toBe(200)
    expect(reply.body).toBe(buffer)
    expect(headers).toEqual({
      "Content-Type": "application/test",
      "Content-Disposition": `attachment; filename="_____ _1_.xlsx"; filename*=UTF-8''${encodeURIComponent('คะแนน "1".xlsx')}`,
    })
  })
})

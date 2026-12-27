/**
 * Refuses text the database cannot store (lib/storable-text.ts), for every route
 * at once: Zod's strings allow it, and no field has a use for it. It runs after
 * the access hook, so a course the caller cannot see is still the same 404 (A-13).
 */
import type { FastifyRequest } from "fastify"
import { BadRequestError } from "../lib/errors.js"
import { isStorable } from "../lib/storable-text.js"

function allStorable(value: unknown): boolean {
  if (typeof value === "string") return isStorable(value)
  if (typeof value !== "object" || value === null) return true
  if (Array.isArray(value)) return value.every(allStorable)
  return Object.entries(value).every(([k, v]) => isStorable(k) && allStorable(v))
}

export async function refuseUnstorableText(request: FastifyRequest): Promise<void> {
  // A file is no part of this: request.body is empty for a multipart form.
  if (![request.params, request.query, request.body].every(allStorable)) {
    throw new BadRequestError("มีอักขระที่ระบบเก็บไม่ได้ปนอยู่ — ลบข้อความช่องนั้นแล้วพิมพ์ใหม่")
  }
}

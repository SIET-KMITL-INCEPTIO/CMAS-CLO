/**
 * The one way a route reads an uploaded file (S-6): a single part named
 * "file", read into memory under the 10 MB cap set in app.ts, never written
 * to disk. Size and type problems are 400s with a message the instructor can act on.
 */
import type { FastifyRequest } from "fastify"
import { BadRequestError } from "./errors.js"
import { storable } from "./storable-text.js"

const UNREADABLE = "อ่านไฟล์ที่ส่งมาไม่ได้ — เลือกไฟล์แล้วส่งใหม่อีกครั้ง"

export async function readUpload(
  req: FastifyRequest,
): Promise<{ buffer: Buffer; fileName: string }> {
  if (!req.isMultipart()) throw new BadRequestError("ส่งไฟล์แบบ multipart/form-data ในช่อง file")
  // A broken form (no boundary, cut off) is thrown by the parser as a plain Error: a 500 if left alone.
  const part = await req.file().catch(() => {
    throw new BadRequestError(UNREADABLE)
  })
  if (!part || part.fieldname !== "file") throw new BadRequestError("ไม่พบไฟล์ในช่อง file")
  let buffer: Buffer
  try {
    buffer = await part.toBuffer()
  } catch (err) {
    const tooLarge = (err as { code?: unknown }).code === "FST_REQ_FILE_TOO_LARGE"
    throw new BadRequestError(tooLarge ? "ไฟล์ใหญ่เกิน 10 MB" : UNREADABLE)
  }
  return { buffer, fileName: storable(part.filename).slice(0, 200) || "upload.xlsx" }
}

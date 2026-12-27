import type { FastifyRequest } from "fastify"
import { describe, expect, it } from "vitest"
import { BadRequestError } from "./errors.js"
import { readUpload } from "./upload.js"

type Part = { fieldname: string; filename: string; toBuffer: () => Promise<Buffer> }
const part = (over: Partial<Part> = {}): Part => ({
  fieldname: "file",
  filename: "scores.xlsx",
  toBuffer: () => Promise.resolve(Buffer.from("data")),
  ...over,
})
const request = (p: Part | undefined, multipart = true) =>
  ({
    isMultipart: () => multipart,
    file: () => Promise.resolve(p),
  }) as unknown as FastifyRequest

/** The 400 a refused upload ends in. */
async function refusal(req: FastifyRequest) {
  const err = await readUpload(req).then(
    () => undefined,
    (e: unknown) => e,
  )
  expect(err).toBeInstanceOf(BadRequestError)
  return (err as BadRequestError).message
}

describe("readUpload (S-6)", () => {
  it("returns the bytes and the name", async () => {
    expect(await readUpload(request(part()))).toEqual({
      buffer: Buffer.from("data"),
      fileName: "scores.xlsx",
    })
  })

  it("cuts a very long name to 200 characters and names a nameless file", async () => {
    const long = await readUpload(request(part({ filename: "a".repeat(300) })))
    expect(long.fileName).toBe("a".repeat(200))
    const none = await readUpload(request(part({ filename: "" })))
    expect(none.fileName).toBe("upload.xlsx")
  })

  it("drops characters the database cannot store from the name", async () => {
    const odd = await readUpload(request(part({ filename: "sc\0ores\ud800.xlsx" })))
    expect(odd.fileName).toBe("scores.xlsx")
  })

  it("asks for multipart when the request is not", async () => {
    expect(await refusal(request(part(), false))).toContain("multipart/form-data")
  })

  it("refuses a missing part or one in another field", async () => {
    expect(await refusal(request(undefined))).toBe("ไม่พบไฟล์ในช่อง file")
    expect(await refusal(request(part({ fieldname: "photo" })))).toBe("ไม่พบไฟล์ในช่อง file")
  })

  it("reports the size limit when the part cannot be read whole", async () => {
    const limit = Object.assign(new Error("limit"), { code: "FST_REQ_FILE_TOO_LARGE" })
    const tooBig = part({ toBuffer: () => Promise.reject(limit) })
    expect(await refusal(request(tooBig))).toBe("ไฟล์ใหญ่เกิน 10 MB")
  })

  it("does not blame the size when the file was cut off on the way", async () => {
    const cut = part({ toBuffer: () => Promise.reject(new Error("Unexpected end of form")) })
    expect(await refusal(request(cut))).toContain("อ่านไฟล์ที่ส่งมาไม่ได้")
  })
})

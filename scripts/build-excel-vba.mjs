/**
 * Puts the VBA in app/excel-addin/src into an Excel file, without the VBA editor.
 *
 *   node scripts/build-excel-vba.mjs IN.xlsm OUT.xlsm
 *
 * IN is a file that already holds every module of src/ (the released template).
 * Each module's source is replaced and the compiled code beside it is dropped,
 * so Excel compiles the project from source when it runs: no stale p-code, no
 * hand import. Open and save OUT in Excel before publishing it (README).
 *
 * Format: [MS-OVBA] 2.3.4 (storages and streams) and 2.4.1 (compression).
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { pathToFileURL } from "node:url"

const require = createRequire(new URL("../app/server/package.json", import.meta.url))
const { CFB } = require("xlsx")
const SRC = new URL("../app/excel-addin/src/", import.meta.url)
const CHUNK = 4096

/** Bits used by the offset half of a copy token, `pos` bytes into a chunk (2.4.1.3.19.1). */
const offsetBits = (pos) => Math.max(4, Math.ceil(Math.log2(pos)))

export function decompress(buf) {
  if (buf[0] !== 1) throw new Error("not a VBA compressed container")
  const out = []
  let p = 1
  while (p < buf.length) {
    const header = buf.readUInt16LE(p)
    const end = Math.min(buf.length, p + (header & 0xfff) + 3)
    p += 2
    const start = out.length
    if (!(header & 0x8000)) {
      while (p < end) out.push(buf[p++])
      continue
    }
    while (p < end) {
      const flags = buf[p++]
      for (let bit = 0; bit < 8 && p < end; bit++) {
        if (!(flags & (1 << bit))) {
          out.push(buf[p++])
          continue
        }
        const token = buf.readUInt16LE(p)
        p += 2
        const bits = offsetBits(out.length - start)
        const length = (token & (0xffff >> bits)) + 3
        const offset = (token >> (16 - bits)) + 1
        for (let i = 0; i < length; i++) out.push(out[out.length - offset])
      }
    }
  }
  return Buffer.from(out)
}

export function compress(data) {
  const parts = [Buffer.from([1])]
  for (let start = 0; start < data.length; start += CHUNK) {
    const chunk = data.subarray(start, start + CHUNK)
    const out = []
    // Earlier positions of each three-byte run, newest last.
    const seen = new Map()
    const at = (i) => (chunk[i] << 16) | (chunk[i + 1] << 8) | chunk[i + 2]
    const note = (i) => {
      if (i + 2 < chunk.length) seen.set(at(i), [...(seen.get(at(i)) ?? []).slice(-15), i])
    }
    let p = 0
    while (p < chunk.length) {
      const flagAt = out.push(0) - 1
      for (let bit = 0; bit < 8 && p < chunk.length; bit++) {
        const bits = p ? offsetBits(p) : 4
        const max = Math.min((0xffff >> bits) + 3, chunk.length - p)
        let length = 0
        let from = 0
        for (const c of (p + 2 < chunk.length && seen.get(at(p))) || []) {
          let n = 0
          while (n < max && chunk[c + n] === chunk[p + n]) n++
          if (n >= length) [length, from] = [n, c]
        }
        if (length < 3) {
          note(p)
          out.push(chunk[p++])
          continue
        }
        const token = ((p - from - 1) << (16 - bits)) | (length - 3)
        out.push(token & 0xff, token >> 8)
        out[flagAt] |= 1 << bit
        for (let i = 0; i < length; i++) note(p++)
      }
    }
    // A chunk that did not shrink is stored raw, which must be a full 4096 bytes.
    const raw = out.length > CHUNK
    const body = raw ? Buffer.concat([chunk, Buffer.alloc(CHUNK - chunk.length)]) : Buffer.from(out)
    const header = Buffer.alloc(2)
    header.writeUInt16LE((raw ? 0x3000 : 0xb000) | (body.length - 1))
    parts.push(header, body)
  }
  return Buffer.concat(parts)
}

/** The modules a decompressed `dir` stream lists, with where each source offset is stored. */
function modulesOf(dir) {
  const found = []
  let p = 0
  while (p + 6 <= dir.length) {
    const id = dir.readUInt16LE(p)
    let size = dir.readUInt32LE(p + 2)
    if (id === 0x0009) size = 6 // PROJECTVERSION states 4 and is followed by 6
    const body = p + 6
    if (id === 0x0019) found.push({ name: dir.toString("latin1", body, body + size) })
    if (id === 0x001a) found.at(-1).stream = dir.toString("latin1", body, body + size)
    if (id === 0x0031) found.at(-1).offsetAt = body
    p = body + size
  }
  return found
}

/** What the module stream holds: an exported .cls without its file header, plus VB_Base. */
function moduleSource(name, ext, previous) {
  const text = readFileSync(new URL(name + ext, SRC), "latin1")
  if (ext === ".bas") return text
  const base = /^Attribute VB_Base = .*\r\n/m.exec(previous)?.[0] ?? ""
  return text
    .slice(text.indexOf("Attribute VB_Name"))
    .replace(/^(Attribute VB_Name = .*\r\n)/, (line) => line + base)
}

export function rebuildVbaProject(bin) {
  const cfb = CFB.read(bin, { type: "buffer" })
  const index = (path) => cfb.FullPaths.findIndex((p) => p.endsWith(path))
  const get = (path) => Buffer.from(cfb.FileIndex[index(path)].content)
  const set = (path, content) =>
    Object.assign(cfb.FileIndex[index(path)], { content, size: content.length })

  const dir = decompress(get("/VBA/dir"))
  const files = new Map(readdirSync(SRC).map((f) => [f.slice(0, -4), f.slice(-4)]))
  for (const m of modulesOf(dir)) {
    const path = `/VBA/${m.stream}`
    const previous = decompress(get(path).subarray(dir.readUInt32LE(m.offsetAt)))
    const ext = files.get(m.name)
    const source = ext
      ? Buffer.from(moduleSource(m.name, ext, previous.toString("latin1")), "latin1")
      : previous // ThisWorkbook and the sheets
    set(path, compress(source))
    dir.writeUInt32LE(0, m.offsetAt)
    files.delete(m.name)
  }
  if (files.size) throw new Error(`not in the input file: ${[...files.keys()].join(", ")}`)
  set("/VBA/dir", compress(dir))
  // Version 0xFFFF: "no compiled code here", so Excel compiles from the source.
  set("/VBA/_VBA_PROJECT", Buffer.from([0xcc, 0x61, 0xff, 0xff, 0, 0, 0]))
  // Excel's cache of the compiled code; cfb_gc then relinks the directory.
  for (let i = cfb.FullPaths.length - 1; i > 0; i--) {
    if (!cfb.FullPaths[i].includes("/__SRP_")) continue
    cfb.FullPaths.splice(i, 1)
    cfb.FileIndex.splice(i, 1)
  }
  CFB.utils.cfb_gc(cfb)
  return Buffer.from(CFB.write(cfb, { type: "buffer", fileType: "cfb" }))
}

export function rebuildWorkbook(file) {
  const zip = CFB.read(file, { type: "buffer" })
  const entry = CFB.find(zip, "/xl/vbaProject.bin")
  if (!entry) throw new Error("the input has no VBA project")
  entry.content = rebuildVbaProject(Buffer.from(entry.content))
  entry.size = entry.content.length
  return Buffer.from(CFB.write(zip, { type: "buffer", fileType: "zip", compression: true }))
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [input, output] = process.argv.slice(2)
  if (!input || !output) {
    console.error("usage: node scripts/build-excel-vba.mjs IN.xlsm OUT.xlsm")
    process.exit(2)
  }
  writeFileSync(output, rebuildWorkbook(readFileSync(input)))
  console.log(`wrote ${output}: open and save it in Excel, then package-workbook (README)`)
}

/**
 * Builds the raw score workbook template and the raw add-in from
 * app/excel-addin/src, in the Excel installed on this Windows machine.
 *
 *   node scripts/build-excel-template.mjs OUT_DIR
 *
 * 1. build-excel-vba.mjs puts today's source into the released template.
 * 2. Excel opens it and the VBA itself draws a two-student course, served by
 *    this script on localhost, so the template's cell styles are the VBA's own.
 * 3. The contents are cleared, the styles stay, and Excel saves the file:
 *    OUT_DIR/CMAS-raw.xlsm and OUT_DIR/CMAS-raw.xlam.
 * Then run `build-excel-addin.py package-workbook` and `package` on them (README).
 *
 * workbook-fill.ts reads the styles by cell, so the sample's shape is a contract:
 * C an open activity, D a closed one, E the total; row 6 enrolled, row 7 withdrawn.
 */
import { spawn } from "node:child_process"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { createRequire } from "node:module"
import { resolve } from "node:path"
import { rebuildWorkbook } from "./build-excel-vba.mjs"

const { CFB } = createRequire(new URL("../app/server/package.json", import.meta.url))("xlsx")
const RELEASED = new URL("../app/excel-addin/release/CMAS-template.xlsm", import.meta.url)
const INFO = new URL("../app/excel-addin/src/modCmasInfo.bas", import.meta.url)
const VERSION = /CMAS_ADDIN_VERSION As String = "([^"]+)"/.exec(readFileSync(INFO, "ascii"))[1]
const CUSTOM = "docProps/custom.xml"

const course = { id: "sample", code: "0", name: "0", section: "0", semester: 1, year: 2569 }
const activity = (id, closedAt) => ({ id, name: id, maxScore: 10, closedAt })
const student = (id, status) => ({ id, studentCode: id, name: id, status, scores: { a1: 1 } })
const ANSWERS = {
  "/excel/token": { data: { status: "ok", token: "sample", course } },
  "/excel/addin": { data: { version: VERSION, workbook: { version: VERSION } } },
  "/courses/sample/revision": { data: { revision: 1 } },
  "/courses/sample/scores": {
    data: {
      course: { ...course, nameEn: null, credits: "0", instructors: [] },
      activities: [activity("a1", null), activity("a2", "2026-01-01T00:00:00Z")],
      students: [student("s1", "ENROLLED"), student("s2", "WITHDRAWN")],
    },
    meta: { total: 2 },
  },
}

const read = (file) => CFB.read(file, { type: "buffer" })
const write = (zip) =>
  Buffer.from(CFB.write(zip, { type: "buffer", fileType: "zip", compression: true }))
const editPart = (zip, path, edit) => {
  const entry = CFB.find(zip, `/${path}`)
  entry.content = Buffer.from(edit(Buffer.from(entry.content).toString("utf8")), "utf8")
  entry.size = entry.content.length
}

/** The settings the server normally stamps into a download (workbook-stamp.ts). */
function stamp(file, props) {
  const zip = read(file)
  const ns = "http://schemas.openxmlformats.org/officeDocument/2006"
  const items = Object.entries(props).map(
    ([name, value], i) =>
      `<property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="${i + 2}" name="${name}"><vt:lpwstr>${value}</vt:lpwstr></property>`,
  )
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Properties xmlns="${ns}/custom-properties" xmlns:vt="${ns}/docPropsVTypes">${items.join("")}</Properties>`
  CFB.utils.cfb_add(zip, `/${CUSTOM}`, Buffer.from(xml))
  editPart(zip, "_rels/.rels", (s) =>
    s.replace(
      "</Relationships>",
      `<Relationship Id="custom" Type="${ns}/relationships/custom-properties" Target="${CUSTOM}"/></Relationships>`,
    ),
  )
  editPart(zip, "[Content_Types].xml", (s) =>
    s.replace(
      "</Types>",
      `<Override PartName="/${CUSTOM}" ContentType="application/vnd.openxmlformats-officedocument.custom-properties+xml"/></Types>`,
    ),
  )
  return write(zip)
}

/** The sample's settings must not travel in the template. */
function unstamp(file) {
  const zip = read(file)
  CFB.utils.cfb_del(zip, `/${CUSTOM}`)
  editPart(zip, "_rels/.rels", (s) => s.replace(/<Relationship [^>]*custom-properties"[^>]*>/, ""))
  editPart(zip, "[Content_Types].xml", (s) =>
    s.replace(/<Override [^>]*\/docProps\/custom\.xml"[^>]*>/, ""),
  )
  return write(zip)
}

const DRAW = `
param($sample, $plain, $xlsm, $xlam)
$ErrorActionPreference = 'Stop'
$x = New-Object -ComObject Excel.Application
$x.DisplayAlerts = $false
try {
  $wb = $x.Workbooks.Open($sample)
  # The released template holds an empty _cmas sheet; naming the course lets the VBA attach to it.
  foreach ($s in $wb.Worksheets) { if ($s.Name -eq '_cmas') {
    $s.Range('B1').Value2 = 'sample'; $s.Range('B2').Value2 = $wb.Worksheets.Item(1).Name
  } }
  $x.Run("'$($wb.Name)'!CmasConnect")
  $x.Run("'$($wb.Name)'!CmasDisconnect")
  $sheet = $wb.Worksheets.Item(1); $base = $wb.Worksheets.Item('_cmas')
  if ($sheet.Range('E5').Formula -ne '=SUM(C5:D5)') { throw 'the sample course was not drawn' }
  $sheet.Unprotect()
  [void]$sheet.UsedRange.ClearContents()
  [void]$base.Cells.Clear()
  $sheet.Name = -join [char[]](0x0E04, 0x0E30, 0x0E41, 0x0E19, 0x0E19)
  $no = [Type]::Missing
  $sheet.Protect($no, $false, $true, $true, $false, $false, $true, $true)
  $wb.SaveAs($xlsm, 52); $wb.Close($false)
  $wb = $x.Workbooks.Open($plain)
  $wb.SaveAs($xlam, 55); $wb.Close($false)
} finally { $x.Quit(); [void][Runtime.InteropServices.Marshal]::ReleaseComObject($x) }
`

const dir = process.argv[2] && resolve(process.argv[2])
if (!dir || process.platform !== "win32") {
  console.error("usage (Windows with Excel): node scripts/build-excel-template.mjs OUT_DIR")
  process.exit(2)
}
mkdirSync(dir, { recursive: true })
const at = (name) => resolve(dir, name)

const server = createServer((req, res) => {
  const answer = ANSWERS[new URL(req.url, "http://localhost").pathname.replace("/api/v1", "")]
  res.writeHead(answer ? 200 : 404, { "content-type": "application/json; charset=utf-8" })
  res.end(JSON.stringify(answer ?? {}))
})
await new Promise((done) => server.listen(0, "127.0.0.1", done))

const rebuilt = rebuildWorkbook(readFileSync(RELEASED))
writeFileSync(at("plain.xlsm"), rebuilt)
const props = {
  CmasApi: `http://127.0.0.1:${server.address().port}`,
  CmasCourseId: "sample",
  CmasTicket: "sample",
}
writeFileSync(at("sample.xlsm"), stamp(rebuilt, props))
writeFileSync(at("draw.ps1"), DRAW)
const files = ["sample.xlsm", "plain.xlsm", "CMAS-raw.xlsm", "CMAS-raw.xlam"].map(at)
// A VBA error opens a dialog nobody sees and waits for ever: say so after a while.
const slow = setTimeout(
  () => console.error("Excel has not answered for 40 s: a VBA error dialog may be open in it"),
  40_000,
)
const code = await new Promise((done) =>
  spawn(
    "powershell",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", at("draw.ps1"), ...files],
    { stdio: "inherit" },
  ).on("exit", done),
)
clearTimeout(slow)
server.close()
if (code !== 0) process.exit(code ?? 1)
writeFileSync(at("CMAS-raw.xlsm"), unstamp(readFileSync(at("CMAS-raw.xlsm"))))
console.log(`wrote ${at("CMAS-raw.xlsm")} and CMAS-raw.xlam: now package them (README)`)

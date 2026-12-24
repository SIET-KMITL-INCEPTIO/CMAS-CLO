/** Reads back a filled score workbook the way Excel would: cell address → value, per sheet. */
import * as XLSX from "xlsx"

type Cells = Record<string, string | number | undefined>

export function readFilled(workbook: Buffer) {
  const wb = XLSX.read(workbook, { type: "buffer", cellFormula: true, cellStyles: true })
  const cells = (sheet: XLSX.WorkSheet): Cells =>
    Object.fromEntries(
      Object.entries(sheet)
        .filter(([address]) => !address.startsWith("!"))
        .map(([address, c]) => [address, (c as XLSX.CellObject).v as string | number | undefined]),
    )
  const [form, base] = wb.SheetNames.map((name) => wb.Sheets[name]!) as [
    XLSX.WorkSheet,
    XLSX.WorkSheet,
  ]
  return { names: wb.SheetNames, form: cells(form), base: cells(base), formSheet: form }
}

/** The same workbook with a few bytes for its VBA: compressing the real 200 KB is slow under coverage. */
export function withSmallVba(workbook: Buffer): Buffer {
  const zip = XLSX.CFB.read(workbook, { type: "buffer" })
  const vba = XLSX.CFB.find(zip, "/xl/vbaProject.bin")
  if (!vba) throw new Error("no VBA project")
  const content = Buffer.from("vba")
  Object.assign(vba, { content, size: content.length })
  return Buffer.from(XLSX.CFB.write(zip, { fileType: "zip", type: "buffer" }))
}

/** One part of the file, as bytes. */
export function partOf(workbook: Buffer, path: string): Buffer {
  const entry = XLSX.CFB.find(XLSX.CFB.read(workbook, { type: "buffer" }), `/${path}`)
  if (!entry) throw new Error(`no part ${path}`)
  return Buffer.from(entry.content as Uint8Array)
}

export const partNames = (workbook: Buffer): string[] =>
  XLSX.CFB.read(workbook, { type: "buffer" })
    .FullPaths.filter((p: string) => !p.endsWith("/"))
    .sort()

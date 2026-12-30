import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import type { Page, Response } from "@playwright/test"
import { API, ONLINE } from "./session"

type Call = {
  step: string
  method: string
  url: string
  status: number
  ms: number
  request: unknown
  response: unknown
}

// test-report.py --online keeps every run in a folder of its own.
const OUT = process.env.E2E_TRAFFIC_DIR ?? path.resolve(__dirname, "../../../reports/journey")
const SECRET = /token|deviceCode|userCode/i

/** Tokens never reach the report, and a long list is cut to its first items. */
function tidy(value: unknown): unknown {
  if (Array.isArray(value))
    return value.length > 2
      ? [...value.slice(0, 2).map(tidy), `… รวม ${value.length} รายการ`]
      : value.map(tidy)
  if (value === null || typeof value !== "object") return value
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [
      k,
      SECRET.test(k) && typeof v === "string" ? "[ซ่อน]" : tidy(v),
    ]),
  )
}

const parse = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return text.slice(0, 200)
  }
}

async function bodyOf(res: Response) {
  // Real people's names and addresses, when the database is a real one.
  if (ONLINE && /\/users(\?|$)/.test(res.url()) && res.request().method() === "GET") return "[ซ่อน]"
  const type = res.headers()["content-type"] ?? ""
  if (!type.includes("json")) return `[ไฟล์ ${type.split(";")[0]}]`
  return tidy(parse(await res.text().catch(() => "")))
}

/** Records every API request the page makes, with its answer, under the step running at the time. */
export function recordTraffic(page: Page) {
  const calls: Call[] = []
  const pending: Promise<void>[] = []
  let step = ""
  page.on("response", (res) => {
    const req = res.request()
    // The live-update stream never ends, so it has no body to read.
    if (!res.url().startsWith(API) || req.method() === "OPTIONS" || res.url().endsWith("/events"))
      return
    const isFile = (req.headers()["content-type"] ?? "").startsWith("multipart/")
    const call: Call = {
      step,
      method: req.method(),
      url: res.url().slice(API.length),
      status: res.status(),
      ms: 0,
      request: isFile ? "[ไฟล์ .xlsx]" : tidy(parse(req.postData() ?? "null")),
      response: null,
    }
    calls.push(call)
    pending.push(
      bodyOf(res).then((body) => {
        call.response = body
        call.ms = Math.round(req.timing().responseEnd)
      }),
    )
  })
  return {
    calls,
    step: (name: string) => (step = name),
    /** One file per part; the page is rebuilt from every part there is. */
    async save(name: string) {
      // A page that navigates away can leave a body that never arrives; don't wait for it.
      await Promise.race([
        Promise.allSettled(pending),
        new Promise((resolve) => setTimeout(resolve, 5_000)),
      ])
      mkdirSync(OUT, { recursive: true })
      writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify(calls, null, 2))
      const all = readdirSync(OUT)
        .filter((f) => f.endsWith(".json"))
        .sort()
        .flatMap((f) => JSON.parse(readFileSync(path.join(OUT, f), "utf8")) as Call[])
      writeFileSync(path.join(OUT, "report.html"), html(all))
    },
  }
}

const esc = (v: unknown) =>
  (typeof v === "string" ? v : JSON.stringify(v, null, 2))
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")

function html(calls: Call[]) {
  const steps = [...new Set(calls.map((c) => c.step))]
  const row = (c: Call) =>
    `<details><summary><b>${c.method}</b> <code>${esc(c.url)}</code> <span class="${c.status < 400 ? "ok" : "bad"}">${c.status}</span> <small>${c.ms} ms</small></summary>` +
    (c.request === null ? "" : `<h3>Request</h3><pre>${esc(c.request)}</pre>`) +
    `<h3>Response</h3><pre>${esc(c.response)}</pre></details>`
  return `<!DOCTYPE html><html lang="th"><head><meta charset="utf-8"><title>Request / Response ตั้งแต่ต้นจนจบ</title><style>
body{font:16px/1.6 "Leelawadee UI","Noto Sans Thai",system-ui,sans-serif;max-width:960px;margin:0 auto;padding:32px 16px;color:#191919}
h1{font-size:28px;margin:0}h2{font-size:19px;margin:32px 0 4px}h3{font-size:14px;margin:8px 0 0;color:#666}
summary{cursor:pointer;padding:6px 0;border-bottom:1px solid #e7e7e7;overflow-wrap:anywhere}small,p{color:#666}
pre{background:#f6f6f6;padding:12px;overflow:auto;max-height:360px;font-size:13px;margin:4px 0 8px}.ok{color:#006c10}.bad{color:#b32425}
</style></head><body><h1>Request / Response ตั้งแต่ต้นจนจบ</h1><p>${steps.length} ขั้น · ${calls.length} คำขอ · กดแต่ละแถวเพื่อดูข้อมูลที่ส่งและตอบกลับ</p>
${steps
  .map(
    (s) =>
      `<h2>${esc(s)}</h2>${calls
        .filter((c) => c.step === s)
        .map(row)
        .join("")}`,
  )
  .join("")}</body></html>`
}

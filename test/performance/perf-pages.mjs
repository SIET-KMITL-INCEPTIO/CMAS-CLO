/**
 * Browser half of perf-pages.py: opens each page with an empty cache (first
 * visit), reloads it (cache warm) and prints the timings as one JSON line.
 * Time = navigation start until the page's own data is on screen.
 */
import { createHash, createHmac, randomUUID } from "node:crypto"
import { PrismaClient } from "@prisma/client"
import { chromium } from "@playwright/test"

const { PERF_CLIENT, PERF_USER, PERF_COURSE, JWT_SECRET } = process.env
const ROUNDS = Number(process.env.PERF_ROUNDS)
const course = `/courses/${PERF_COURSE}`

// [name, path, text that only shows once the data has arrived]
const PAGES = [
  ["รายการรายวิชา", "/courses", "PERF-200"],
  ["ภาพรวมรายวิชา", course, "ผู้ผ่านราย CLO"],
  ["CLO (แผนรายวิชา)", `${course}/clos`, "ผลลัพธ์การเรียนรู้ทดสอบข้อ 5"],
  ["จุดประสงค์ (แผนรายวิชา)", `${course}/objectives`, "จุดประสงค์ทดสอบ"],
  ["กิจกรรม (แผนรายวิชา)", `${course}/activities`, "กิจกรรม 20"],
  ["รายชื่อนักศึกษา", `${course}/roster`, "นักศึกษาทดสอบ 1"],
  ["คะแนน / ผลลัพธ์", `${course}/results`, "นักศึกษาทดสอบ 1"],
  ["ตัดเกรด", `${course}/grading`, "นักศึกษาทดสอบ 1"],
]

const prisma = new PrismaClient()
const base64url = (value) => Buffer.from(value).toString("base64url")

/** A signed-in browser session, the way test/e2e/support/session.ts makes one. */
async function signIn(context) {
  const now = Math.floor(Date.now() / 1000)
  const body = [
    { alg: "HS256" },
    {
      sub: PERF_USER,
      role: "INSTRUCTOR",
      typ: "refresh",
      jti: randomUUID(),
      iat: now,
      exp: now + 600,
    },
  ]
    .map((part) => base64url(JSON.stringify(part)))
    .join(".")
  const token = `${body}.${createHmac("sha256", JWT_SECRET).update(body).digest("base64url")}`
  const row = await prisma.refreshToken.create({
    data: {
      userId: PERF_USER,
      tokenHash: createHash("sha256").update(token).digest("hex"),
      familyId: "",
      expiresAt: new Date(Date.now() + 600_000),
    },
  })
  await prisma.refreshToken.update({ where: { id: row.id }, data: { familyId: row.id } })
  await context.addCookies([
    {
      name: "cmas_rt",
      value: token,
      domain: "localhost",
      path: "/api/v1/auth",
      httpOnly: true,
      sameSite: "Strict",
    },
  ])
}

/** Runs in every document: adds up the time the main thread was blocked. */
function watchLongTasks() {
  window.__busy = 0
  new PerformanceObserver((list) => {
    for (const task of list.getEntries()) window.__busy += task.duration
  }).observe({ type: "longtask", buffered: true })
}

async function timed(page, bytes, navigate, text) {
  bytes.total = 0
  await navigate()
  // Checked once per frame inside the page, so the clock is the page's own
  // (0 = navigation start) and a slow lookup from outside cannot inflate it.
  await page.waitForFunction(
    (wanted) => document.querySelector("main")?.textContent.includes(wanted),
    text,
    { polling: "raf", timeout: 30_000 },
  )
  const inPage = await page.evaluate(
    () =>
      new Promise((resolve) =>
        // Two frames on: the data is painted, not just in the DOM.
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            const ms = performance.now()
            const api = performance
              .getEntriesByType("resource")
              .filter((r) => r.name.includes("/api/v1/") && !r.name.includes("/events"))
            setTimeout(
              () =>
                resolve({
                  ms,
                  apiEnd: Math.max(0, ...api.map((r) => r.responseEnd)),
                  busy: window.__busy,
                }),
              60,
            )
          }),
        ),
      ),
  )
  return { ...inPage, kb: bytes.total / 1024 }
}

const browser = await chromium.launch({ channel: process.env.E2E_CHANNEL ?? "chrome" })
const results = []
try {
  for (const [name, path, text] of PAGES) {
    const result = { name, first: [], reload: [] }
    const refused = [] // API answers of 400 and up, to explain a page that never fills
    try {
      for (let i = 0; i < ROUNDS; i++) {
        const context = await browser.newContext()
        try {
          await signIn(context)
          const page = await context.newPage()
          await page.addInitScript(watchLongTasks)
          page.on("response", (r) => {
            if (r.status() >= 400) refused.push(`${r.status()} ${new URL(r.url()).pathname}`)
          })
          const bytes = { total: 0 }
          const cdp = await context.newCDPSession(page)
          await cdp.send("Network.enable")
          cdp.on("Network.loadingFinished", (e) => (bytes.total += e.encodedDataLength))
          result.first.push(await timed(page, bytes, () => page.goto(PERF_CLIENT + path), text))
          // Let late requests finish, so the reload starts from a settled cache.
          await page.waitForTimeout(500)
          result.reload.push(await timed(page, bytes, () => page.reload(), text))
        } finally {
          await context.close()
        }
      }
      process.stderr.write(`  ${name}: เสร็จ\n`)
    } catch (error) {
      result.error = [error.message.split("\n")[0], ...new Set(refused)].join(" · ")
      process.stderr.write(`  ✕ ${name}: ${result.error}\n`)
    }
    results.push(result)
  }
} finally {
  await browser.close()
  await prisma.$disconnect()
}
console.log(JSON.stringify(results))

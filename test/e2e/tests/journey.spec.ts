import { createHash, randomBytes } from "node:crypto"
import { createRequire } from "node:module"
import { readFileSync } from "node:fs"
import path from "node:path"
import { expect, test, type Locator, type Page, type Request } from "@playwright/test"
import { API, ONLINE, prisma } from "../support/session"
import { recordTraffic } from "../support/traffic"

/**
 * One course from the first sign-in to its deletion, through the real screens:
 * every form is filled in, and every write waits for the server's answer.
 * reports/journey/report.html then lists each request with its response.
 *
 *   npm run test:e2e:local -- journey     # throwaway database
 *   npm run test:online                    # Supabase or a deployed site → reports/online-<time>/
 */
const XLSX = createRequire(path.resolve(__dirname, "../../../app/server/package.json"))(
  "xlsx",
) as typeof import("xlsx")

const DOMAIN = process.env.E2E_ACCOUNT_DOMAIN ?? "cmas.local"
const ADMIN = `admin@${DOMAIN}`
const INSTRUCTOR = `instructor1@${DOMAIN}`
const INSTRUCTOR_2 = `instructor2@${DOMAIN}`
// A new code each run: a run that stopped half-way leaves its course behind.
const CODE = `9${String(Date.now()).slice(-7)}`
const MIDTERM = "สอบกลางภาค"
const PROJECT = "โครงงาน"

test.afterAll(async () => {
  await prisma.$disconnect()
})

/**
 * Counts the API requests in flight from now on; the result waits until they are done.
 * A save reloads the lists on the page, and without the wait the next form can open on
 * the old ones. Not "networkidle": the live-update stream (/events) never ends.
 */
function watchReloads(page: Page) {
  const busy = new Set<Request>()
  let lastChange = Date.now()
  const start = (r: Request) => {
    if (!r.url().startsWith(API) || r.url().endsWith("/events")) return
    busy.add(r)
    lastChange = Date.now()
  }
  const end = (r: Request) => {
    if (busy.delete(r)) lastChange = Date.now()
  }
  page.on("request", start).on("requestfinished", end).on("requestfailed", end)
  return async () => {
    const deadline = Date.now() + 5_000
    while ((busy.size > 0 || Date.now() - lastChange < 200) && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 25))
    page.off("request", start).off("requestfinished", end).off("requestfailed", end)
  }
}

/** Runs `action`, waits for the reload after it, and returns the answer to the write it causes. */
async function write(
  page: Page,
  method: string,
  url: RegExp,
  action: () => Promise<unknown>,
  status?: number,
) {
  const answer = page.waitForResponse(
    (r) => r.request().method() === method && url.test(r.url().replace(API, "")),
  )
  const reloaded = watchReloads(page)
  await action()
  const res = await answer
  await reloaded()
  if (status) expect(res.status(), `${method} ${res.url()}`).toBe(status)
  else expect(res.ok(), `${method} ${res.url()} → ${res.status()}`).toBe(true)
  return res
}

/** A dialog that has finished opening: it moves the focus to its first field one frame after it
 *  appears, and text typed before that lands in the wrong field. */
const dialog = (page: Page, name: string | RegExp) =>
  page.getByRole("dialog", { name }).and(page.locator(".on"))

/** On a page, only its main area: the course list beside it repeats some of the names. */
const button = (scope: Page | Locator, name: string | RegExp) =>
  ("goto" in scope ? scope.getByRole("main") : scope).getByRole("button", {
    name,
    exact: typeof name === "string",
  })

async function download(page: Page, action: () => Promise<unknown>) {
  const file = page.waitForEvent("download")
  await action()
  return readFileSync(await (await file).path())
}

/** Types rows under the header of a template the app produced, as a person would in Excel. */
function fillTemplate(template: Buffer, rows: Map<string, (string | number)[]>) {
  const book = XLSX.read(template)
  const sheet = book.Sheets[book.SheetNames[0]!]!
  const table = XLSX.utils.sheet_to_json<(string | number)[]>(sheet, { header: 1, defval: null })
  const head = table.findIndex((r) => r[0] === "รหัสนักศึกษา")
  const data = [...rows].map(([code, cells]) => [code, ...cells])
  XLSX.utils.sheet_add_aoa(sheet, data, { origin: { r: head + 1, c: 0 } })
  return XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer
}

async function openEmailLink(page: Page, email: string) {
  await page.goto("/auth/login")
  await page.getByLabel("อีเมล").fill("not-an-email")
  await button(page.locator("form"), "ส่งลิงก์เข้าสู่ระบบ").click()
  await expect(page.getByText("กรอกอีเมลให้ถูกต้อง")).toBeVisible()
  // A deployed site would really mail the address, which does not exist.
  if (!ONLINE) {
    await page.getByLabel("อีเมล").fill(email)
    await write(page, "POST", /\/auth\/email-link$/, () =>
      button(page.locator("form"), "ส่งลิงก์เข้าสู่ระบบ").click(),
    )
  }
  // The mail itself is not sent in a test: store a link of our own, as the server would.
  const token = randomBytes(32).toString("base64url")
  await prisma.emailVerificationToken.create({
    data: {
      email,
      userId: (await prisma.user.findUnique({ where: { email } }))?.id ?? null,
      tokenHash: createHash("sha256").update(token).digest("hex"),
      expiresAt: new Date(Date.now() + 600_000),
    },
  })
  await write(page, "POST", /\/auth\/email-link\/verify$/, () => page.goto(`/auth/link#${token}`))
}

async function signInByEmail(page: Page, email: string) {
  await openEmailLink(page, email)
  await expect(page).not.toHaveURL(/auth/)
}

async function signOut(page: Page) {
  await page.locator("header button[aria-expanded]").last().click()
  await write(page, "POST", /\/auth\/logout$/, () =>
    page.getByRole("menuitem", { name: "ออกจากระบบ" }).click(),
  )
  await expect(page).toHaveURL(/auth\/login/)
}

// The request record replaces the trace, which slows every click.
test.use({ trace: "off" })

/** Runs one part of the walkthrough, and checks that nothing was refused but what it expects. */
async function walk(
  page: Page,
  name: string,
  body: (step: (title: string, run: () => Promise<void>) => Promise<void>) => Promise<void>,
  refused: RegExp[] = [],
) {
  test.setTimeout(ONLINE ? 900_000 : 180_000)
  page.setDefaultTimeout(ONLINE ? 30_000 : 5_000)
  // Google's sign-in script is not used here, and waiting for it ties the result to the network.
  const ours = [process.env.E2E_SITE_URL, new URL(API).origin]
  await page.route(
    (url) => url.protocol === "https:" && !ours.includes(url.origin),
    (route) => route.abort(),
  )
  const traffic = recordTraffic(page)
  try {
    await body((title, run) =>
      test.step(title, () => {
        traffic.step(title)
        return run()
      }),
    )
  } finally {
    await traffic.save(name)
  }
  // The refresh before signing in is a 401 by design; anything else refused is listed.
  const failed = traffic.calls
    .filter((c) => c.status >= 400 && c.url !== "/auth/refresh")
    .map((c) => `${c.method} ${c.url} ${c.status}`)
  expect(failed).toEqual(refused.map((r) => expect.stringMatching(r)))
}

test("a course from sign-in to deletion", async ({ page }) => {
  let course = ""
  const open = (tab: string) => page.goto(`/courses/${course}${tab}`)

  await walk(
    page,
    "1-course",
    async (step) => {
      await step("1. เข้าสู่ระบบด้วยลิงก์อีเมล", () => signInByEmail(page, INSTRUCTOR))

      await step("2. สร้างรายวิชา", async () => {
        await page.goto("/courses")
        await button(page, "สร้างรายวิชา").click()
        const form = dialog(page, "สร้างรายวิชา")
        await form.getByLabel("รหัสวิชา").fill(CODE)
        await form.getByLabel("ชื่อรายวิชา (ไทย)").fill("ทดสอบตั้งแต่ต้นจนจบ")
        await form.getByLabel("ชื่อรายวิชา (อังกฤษ)").fill("End to End")
        await form.getByLabel("ภาคการศึกษา").selectOption("2")
        await form.getByLabel("ปีการศึกษา (พ.ศ.)").fill("2568")
        await form.getByLabel("หน่วยกิต", { exact: true }).fill("3")
        await form.getByLabel("บรรยาย").fill("2")
        await form.getByLabel("ปฏิบัติ").fill("2")
        await form.getByLabel("ศึกษาเอง").fill("5")
        const res = await write(page, "POST", /\/courses$/, () =>
          button(form, "สร้างรายวิชา").click(),
        )
        course = ((await res.json()) as { data: { id: string } }).data.id
      })

      await step("3. แก้ไขรายวิชาและผู้สอน", async () => {
        await open("")
        await button(page, "ตั้งค่ารายวิชา").click()
        const form = dialog(page, /ตั้งค่ารายวิชา/)
        await form.getByLabel("ชื่อรายวิชา (อังกฤษ)").fill("End to End Edited")
        await form.getByLabel("ค้นหาผู้สอน").fill(INSTRUCTOR_2)
        await button(form, new RegExp(INSTRUCTOR_2)).click()
        await write(page, "POST", /\/instructors$/, () => button(form, "บันทึกการแก้ไข").click())
        await expect(form).toBeHidden()

        await button(page, "ตั้งค่ารายวิชา").click()
        await button(form, /^เอา อาจารย์ผู้สอน 2.* ออก$/).click()
        await write(page, "DELETE", /\/instructors\//, () => button(form, "บันทึกการแก้ไข").click())
        await expect(form).toBeHidden()
      })

      await step("4. CLO", async () => {
        await open("/clos")
        const add = async (opener: string, description: string, weight: string) => {
          await button(page, opener).first().click()
          const form = dialog(page, "เพิ่ม CLO")
          await form.getByLabel("CLO (ผลลัพธ์การเรียนรู้ระดับรายวิชา)").fill(description)
          await form.getByLabel("น้ำหนักตามแผน (%)").fill(weight)
          await form.locator("#f-bloom").selectOption("APPLY")
          await write(page, "POST", /\/clos$/, () => button(form, "บันทึก").click())
          await expect(form).toBeHidden()
        }
        await add("เพิ่ม CLO ข้อแรก", "อธิบายหลักการได้", "40")
        await add("เพิ่ม CLO", "ประยุกต์ใช้หลักการได้", "50")
        await add("เพิ่ม CLO", "ข้อที่จะลบ", "10")

        await button(page, "แก้ไข").nth(1).click()
        const form = dialog(page, "แก้ไข CLO 2")
        await form.getByLabel("น้ำหนักตามแผน (%)").fill("60")
        await write(page, "PATCH", /\/clos\/\w+$/, () => button(form, "บันทึก").click())
        await expect(form).toBeHidden()

        await button(page, "ลบ").nth(2).click()
        await write(page, "DELETE", /\/clos\//, () =>
          button(dialog(page, /ลบ CLO/), "ลบ CLO").click(),
        )
        // The rows renumber as they move, so wait for the new order before the next click.
        const order = page.getByRole("main").getByText(/หลักการได้$/)
        const [first, second] = ["อธิบายหลักการได้", "ประยุกต์ใช้หลักการได้"]
        await expect(order).toHaveText([first, second])
        for (const expected of [
          [second, first],
          [first, second],
        ]) {
          await write(page, "PATCH", /\/clos\/reorder$/, () =>
            button(page, "เลื่อน CLO 1 ลง").click(),
          )
          await expect(order).toHaveText(expected)
        }

        const mark = page.getByLabel("เกณฑ์ผ่าน CLO ของรายวิชา (%)")
        await mark.fill("55")
        await write(page, "PATCH", /\/courses\/\w+$/, () => mark.press("Enter"))
      })

      await step("5. จุดประสงค์เชิงพฤติกรรม", async () => {
        await open("/objectives")
        const add = async (clo: number, description: string, weight: string) => {
          await button(page, "+ เพิ่มจุดประสงค์").nth(clo).click()
          const form = dialog(page, "เพิ่มจุดประสงค์เชิงพฤติกรรม")
          await form.getByLabel("จุดประสงค์ (พฤติกรรมที่วัดได้)").fill(description)
          await form.getByLabel("น้ำหนักใน CLO (%)").fill(weight)
          await write(page, "POST", /\/objectives$/, () => button(form, "บันทึก").click())
          await expect(form).toBeHidden()
        }
        await add(0, "อธิบายศัพท์พื้นฐาน", "90")
        await add(0, "ข้อที่จะลบ", "10")
        await add(1, "แก้โจทย์ที่กำหนด", "100")

        await button(page, "ลบ").nth(1).click()
        await write(page, "DELETE", /\/objectives\//, () =>
          button(dialog(page, /ลบจุดประสงค์/), "ลบจุดประสงค์").click(),
        )
        await button(page, "แก้ไข").first().click()
        const form = dialog(page, "แก้ไขจุดประสงค์เชิงพฤติกรรม")
        await form.getByLabel("น้ำหนักใน CLO (%)").fill("100")
        await write(page, "PATCH", /\/objectives\//, () => button(form, "บันทึก").click())
      })

      await step("6. กิจกรรมและการเชื่อมกับ CLO", async () => {
        await open("/activities")
        const add = async (opener: string, name: string, weight: string, objective: string) => {
          await button(page, opener).first().click()
          const form = dialog(page, "เพิ่มกิจกรรม")
          await form.getByLabel("ชื่อกิจกรรม").fill(name)
          await form.getByLabel("ร้อยละของสัดส่วนคะแนนในวิชา").fill(weight)
          await form.getByLabel("คะแนนเต็ม").fill(weight)
          await form.getByRole("checkbox", { name: new RegExp(`^${objective}`) }).check()
          await form.getByLabel(`สัดส่วนของ ${objective} (%)`).fill("100")
          await write(page, "POST", /\/activities$/, () => button(form, "บันทึก").click())
          await expect(form).toBeHidden()
        }
        await add("เพิ่มกิจกรรมแรก", MIDTERM, "40", "1.1")
        await add("เพิ่มกิจกรรม", PROJECT, "60", "2.1")

        const row = page.getByRole("row", { name: new RegExp(PROJECT) })
        await button(row.first(), "แก้ไข").click()
        const form = dialog(page, "แก้ไขกิจกรรม")
        await form.getByLabel("คะแนนที่ถือว่าผ่านกิจกรรมนี้").fill("30")
        await write(page, "PATCH", /\/activities\/\w+$/, () => button(form, "บันทึก").click())
        await expect(form).toBeHidden()

        await write(page, "POST", /\/duplicate$/, () => button(row.first(), "ทำสำเนา").click())
        await expect(button(page, "ทำสำเนา")).toHaveCount(3)
        await button(page, "ลบ").last().click()
        await write(page, "DELETE", /\/activities\//, () =>
          button(dialog(page, /ลบกิจกรรม/), "ลบกิจกรรม").click(),
        )
        await expect(button(page, "ทำสำเนา")).toHaveCount(2)

        for (const way of ["ขึ้น", "ลง"])
          await write(page, "PATCH", /\/activities\/reorder$/, () =>
            button(page, `เลื่อน ${PROJECT} ${way}`).click(),
          )
        for (const mode of ["ต่อกลุ่มประเภท", "ทีละกิจกรรม"])
          await write(page, "PUT", /\/group-weights$/, () => button(page, mode).click())
      })

      await step("7. รายชื่อนักศึกษา", async () => {
        await open("/roster")
        await button(page, "เพิ่มนักศึกษา").first().click()
        const form = dialog(page, "เพิ่มนักศึกษาเข้ารายวิชา")
        const fill = async (code: string, name: string) => {
          await form.getByLabel("รหัสนักศึกษา").fill(code)
          await form.getByLabel("ชื่อ-สกุล").fill(name)
        }
        await fill("68000001", "กานต์ ทดสอบ")
        await write(page, "POST", /\/students$/, () => button(form, "บันทึกแล้วเพิ่มต่อ").click())
        await fill("68000001", "รหัสซ้ำ")
        await write(page, "POST", /\/students$/, () => button(form, "บันทึก").click(), 409)
        await fill("68000009", "คนที่จะลบ")
        await write(page, "POST", /\/students$/, () => button(form, "บันทึก").click())
        await expect(form).toBeHidden()

        const last = page.getByRole("row", { name: /68000009/ })
        await button(last, "แก้ไข").click()
        const edit = dialog(page, "แก้ไขข้อมูลนักศึกษา")
        await edit.getByLabel("ชื่อ-สกุล").fill("แก้ชื่อแล้ว")
        await write(page, "PATCH", /\/students\/\w+$/, () => button(edit, "บันทึก").click())
        await expect(edit).toBeHidden()
        await write(page, "POST", /\/withdraw$/, () => button(last, "ถอน").click())
        await write(page, "POST", /\/restore$/, () => button(last, "คืนสถานะ").click())
        await button(last, "ลบ").click()
        await write(page, "DELETE", /\/students\//, () =>
          button(dialog(page, /ลบนักศึกษา/), "ลบนักศึกษา").click(),
        )

        await importFile(page, "รายชื่อนักศึกษา", "นำเข้ารายชื่อจาก Excel", "รายชื่อ", [
          ["68000002", ["ขวัญ ทดสอบ"]],
          ["68000003", ["จิรา ทดสอบ"]],
        ])
        await expect(page.getByRole("row", { name: /68000003/ })).toBeVisible()
      })

      await step("8. คะแนน", async () => {
        const cell = (code: string, activity: string) =>
          page.getByLabel(`คะแนน ${code} · ${activity}`)
        await cell("68000001", MIDTERM).fill("36")
        await write(page, "PUT", /\/scores$/, () => cell("68000001", MIDTERM).press("Enter"))

        // A score over the maximum: the good row is saved, the bad one comes back as a file.
        await importFile(
          page,
          "คะแนน",
          "นำเข้าคะแนนจาก Excel",
          "คะแนน",
          [
            ["68000001", ["กานต์ ทดสอบ", 36, 50]],
            ["68000002", ["ขวัญ ทดสอบ", 999, 999]],
          ],
          true,
        )
        await expect(cell("68000002", MIDTERM)).toHaveValue("")
        await importFile(page, "คะแนน", "นำเข้าคะแนนจาก Excel", "คะแนน", [
          ["68000001", ["กานต์ ทดสอบ", 36, 50]],
          ["68000002", ["ขวัญ ทดสอบ", 24, 30]],
          ["68000003", ["จิรา ทดสอบ", 10, 20]],
        ])
        await expect(cell("68000003", PROJECT)).toHaveValue("20")

        await button(page, "ปิดรับ").first().click()
        await write(page, "POST", /\/close$/, () =>
          button(dialog(page, /ปิดรับคะแนน/), "ปิดรับคะแนน").click(),
        )
        await write(page, "POST", /\/reopen$/, () => button(page, "เปิดรับ").first().click())
        await write(page, "GET", /\/score-changes/, () => button(page, "ประวัติการแก้").click())
        await page.keyboard.press("Escape")

        await button(page, "Excel").click()
        const excel = dialog(page, "นำเข้า / ส่งออก Excel")
        for (const group of ["รายชื่อนักศึกษา", "คะแนน"])
          await download(page, () =>
            button(excel.getByRole("group", { name: group, exact: true }), "ส่งออก").click(),
          )
        await download(page, () => button(excel, /ดาวน์โหลดไฟล์กรอกคะแนน/).click())
      })

      await step("9. ภาพรวม ผลรายคน และแผนช่วยเหลือ", async () => {
        await write(page, "GET", /\/dashboard\/summary$/, () => open(""))
        await expect(page.getByText("ผ่านรายวิชา", { exact: true })).toBeVisible()
        await open("/results")
        await page.getByText("จิรา ทดสอบ").click()
        const plan = page.getByLabel(/แผนพัฒนาผู้เรียน · CLO 1/)
        await plan.fill("สอบซ่อมบทที่ 1")
        await write(page, "PUT", /\/remediation-plans\//, () => plan.blur())
        await plan.fill("")
        await write(page, "DELETE", /\/remediation-plans\//, () => plan.blur())
        await page.keyboard.press("Escape")
        await download(page, () => button(page, "ส่งออกผลการเรียน").click())
      })

      await step("10. การตัดเกรด", async () => {
        await open("/grading")
        await button(page, "ตั้งค่าการตัดเกรด").click()
        await write(page, "PUT", /\/grade-bands$/, () =>
          button(dialog(page, "ตั้งค่าการตัดเกรด"), "บันทึก").click(),
        )
        await button(page, "+ ระดับเกรด").click()
        const band = dialog(page, "เพิ่มระดับเกรด")
        await band.getByLabel("เกรด", { exact: false }).first().fill("A+")
        await band.getByLabel(/คะแนนต่ำสุดของเกรดนี้/).fill("95")
        await write(page, "PUT", /\/grade-bands$/, () => button(band, "บันทึก").click())
        await expect(band).toBeHidden()
        await write(page, "PUT", /\/grade-bands$/, () =>
          button(page.getByRole("row", { name: /^A\+/ }), "ลบ").click(),
        )

        await write(page, "POST", /\/grading\/run$/, () => button(page, "ประมวลผลเกรด").click())
        const row = page.getByRole("row", { name: /ขวัญ ทดสอบ/ })
        const form = dialog(page, /ปรับเกรด/)
        await button(row, "ปรับเกรด").click()
        await form.getByLabel("เกรดที่จะออกจริง").selectOption("B")
        await form.getByLabel("เหตุผลการปรับ").fill("ประเมินใหม่หลังอุทธรณ์")
        await write(page, "PUT", /\/grade-override$/, () =>
          button(form, "บันทึกการปรับเกรด").click(),
        )
        await expect(form).toBeHidden()
        await button(row, "ปรับเกรด").click()
        await write(page, "DELETE", /\/grade-override$/, () =>
          button(form, "ยกเลิกการปรับ").click(),
        )
        await expect(form).toBeHidden()
        await download(page, () => button(page, "ส่งออกผลการเรียน").click())
        await button(page, /ยกเลิกการตรึง/).click()
        await write(page, "DELETE", /\/grading\?/, () =>
          button(dialog(page, "ยกเลิกการตรึงเกรด"), "ยกเลิกการตรึง").click(),
        )
      })

      await step("11. ทำสำเนาและลบรายวิชา", async () => {
        await page.goto("/courses")
        const copy = await write(page, "POST", /\/courses\/\w+\/duplicate$/, () =>
          button(page, new RegExp(`ทำสำเนา.*${CODE}`)).click(),
        )
        const { data } = (await copy.json()) as { data: { section: string } }
        for (const section of [data.section, "01"]) {
          await button(page, `ลบรายวิชานี้ · ${CODE} Sec ${section}`).click()
          const form = dialog(page, /ลบรายวิชา/)
          await form.getByRole("textbox").fill((await form.locator("code").innerText()).trim())
          await write(page, "DELETE", /\/courses\//, () => button(form, "ลบรายวิชา").click())
          await expect(form).toBeHidden()
        }
        expect(await prisma.course.count({ where: { code: CODE } })).toBe(0)
      })

      await step("12. ออกจากระบบ", () => signOut(page))
    },
    [/^POST \/courses\/\w+\/students 409$/], // the student code entered twice
  )
})

test("Excel connection and own account", async ({ page }) => {
  await walk(page, "2-excel", async (step) => {
    await step("13. เข้าสู่ระบบ (อาจารย์อีกคน)", () => signInByEmail(page, INSTRUCTOR_2))

    await step("14. เชื่อมต่อ Excel", async () => {
      // What the add-in does first: ask for the code the instructor types in.
      const code = await page.request.post(`${API}/excel/device`)
      expect(code.ok(), `POST /excel/device → ${code.status()}`).toBe(true)
      const { data } = (await code.json()) as { data: { userCode: string; deviceCode: string } }
      await page.goto("/excel/link")
      await page.getByLabel("รหัสจาก Excel").fill(data.userCode)
      await page.locator("#xl-course").selectOption({ index: 0 })
      await write(page, "POST", /\/excel-links$/, () => button(page, "เชื่อมต่อ").click())
      const token = await page.request.post(`${API}/excel/token`, {
        data: { deviceCode: data.deviceCode },
      })
      expect(token.status(), "POST /excel/token").toBe(201)
      await page.reload()
      await write(page, "DELETE", /\/excel\/links\//, () =>
        button(page, "ตัดการเชื่อมต่อ").first().click(),
      )
      await download(page, () => button(page, /ดาวน์โหลด CMAS\.xlam/).click())
    })

    await step("15. บัญชีของฉัน", async () => {
      await page.locator("header button[aria-expanded]").last().click()
      await page.getByRole("menuitem", { name: "แก้ไขบัญชีของฉัน" }).click()
      const form = dialog(page, "บัญชีของฉัน")
      await form.getByLabel("ชื่อ-สกุล").fill(`อาจารย์ผู้สอน 2 (${Date.now()})`)
      await write(page, "PATCH", /\/auth\/me$/, () => button(form, "บันทึก").click())
      await expect(form).toBeHidden()
    })
  })
})

test("an administrator manages accounts", async ({ page }) => {
  await walk(page, "3-admin", async (step) => {
    const outsider = `outsider-${Date.now()}@${DOMAIN}`
    await step("16. สมัครด้วยอีเมลนอกคณะ", async () => {
      await openEmailLink(page, outsider)
      await expect(page.getByText("รอผู้ดูแลระบบอนุมัติ")).toBeVisible()
    })

    await step("17. ผู้ดูแลระบบจัดการบัญชี", async () => {
      await signInByEmail(page, ADMIN)
      await page.goto("/admin/users")
      const email = `journey-${Date.now()}@${DOMAIN}`
      await button(page, "+ เพิ่มบัญชี").click()
      const add = dialog(page, "เพิ่มบัญชีผู้ใช้")
      await add.getByLabel("อีเมล").fill(email)
      await add.getByLabel("ชื่อ-สกุล").fill("บัญชีทดสอบ")
      await write(page, "POST", /\/users$/, () => button(add, "เพิ่มบัญชี").click())
      await expect(add).toBeHidden()

      await page.getByLabel("ค้นหาผู้ใช้").fill(email)
      const row = page.getByRole("row", { name: new RegExp(email) })
      await button(row, "แก้ไข").click()
      const edit = dialog(page, "แก้ไขบัญชีผู้ใช้")
      await edit.getByLabel("ชื่อ-สกุล").fill("บัญชีทดสอบ แก้ไข")
      await write(page, "PATCH", /\/users\/\w+$/, () => button(edit, "บันทึก").click())
      await expect(edit).toBeHidden()
      await button(row, "ระงับการใช้งาน").click()
      await write(page, "PATCH", /\/status$/, () =>
        button(dialog(page, /ระงับการใช้งาน/), "ระงับการใช้งาน").click(),
      )
      await write(page, "PATCH", /\/status$/, () => button(row, "เปิดใช้งาน").click())
      await write(page, "GET", /\/auth-events/, () => button(row, "ตรวจสอบ").click())
      await page.keyboard.press("Escape")

      await page.getByLabel("ค้นหาผู้ใช้").fill(outsider)
      const waiting = page.getByRole("row", { name: new RegExp(outsider) })
      await write(page, "PATCH", /\/approve$/, () => button(waiting, "อนุมัติ").click())
      await expect(button(waiting, "อนุมัติ")).toBeHidden()
      await signOut(page)
    })
  })
})

/** The three-step import dialog: download the template, fill it in, check it, confirm. */
async function importFile(
  page: Page,
  group: string,
  title: string,
  kind: string,
  rows: [string, (string | number)[]][],
  someFail = false,
) {
  await button(page, "Excel").click()
  const excel = dialog(page, "นำเข้า / ส่งออก Excel")
  await button(excel.getByRole("group", { name: group, exact: true }), "นำเข้า").click()
  const form = dialog(page, title)
  const template = await download(page, () =>
    button(form, new RegExp(`ดาวน์โหลดเทมเพลต${kind}`)).click(),
  )
  await form.getByLabel("เลือกไฟล์ Excel").setInputFiles({
    name: "import.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: fillTemplate(template, new Map(rows)),
  })
  await write(page, "POST", /\/import\/preview$/, () => button(form, "ตรวจไฟล์").click())
  await write(page, "POST", /\/import\/commit$/, () => button(form, /ยืนยันนำเข้า/).click())
  await expect(form.getByText("นำเข้าเสร็จแล้ว")).toBeVisible()
  await expect(form.getByText(/ไม่ผ่าน \d+ แถว/)).toHaveCount(someFail ? 1 : 0)
  if (someFail) await download(page, () => button(form, "ดาวน์โหลดรายงานแถวที่ไม่ผ่าน").click())
  await button(form, "ปิด").last().click()
  await expect(form).toBeHidden()
}

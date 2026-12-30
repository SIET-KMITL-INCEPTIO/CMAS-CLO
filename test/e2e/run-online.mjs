#!/usr/bin/env node
/**
 * The whole journey (every form, sign-in to deletion) over the internet. test-report.py
 * --online runs this file and writes the same report as for a local run:
 *
 *   npm run test:online                                 # this code, on Supabase
 *   npm run test:online -- --url https://site           # a deployed site
 *   npm run test:online -- --url https://site --read-only  # writes nothing, needs no database
 *   npm run test:online -- --clean                      # remove what a killed run left behind
 *
 *   --api https://host   the server's origin, when the site calls it on another one
 *
 * The database is DATABASE_URL, or the one in app/server/.env. With --url it must be the
 * database that site uses: nobody can sign in with Google here, so sign-in links are stored
 * in it directly. No email is ever sent.
 *
 * Shares the database with real courses: it signs in only as accounts it made under
 * online.cmas.test (one of them an ADMIN), and removes them and their courses at the end.
 */
import { spawnSync } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs, parseEnv } from "node:util"
import { PrismaClient } from "@prisma/client"
import { buildApps, localAppEnv, playwright } from "./support/runner.mjs"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")
// .test is reserved (RFC 2606): no real mailbox can ever match.
const DOMAIN = "online.cmas.test"

/** An origin; https, unless it is this computer. */
function origin(value) {
  if (!value) return undefined
  const url = new URL(value)
  if (url.protocol !== "https:" && url.hostname !== "localhost")
    throw new Error(`${value} must start with https://`)
  return url.origin
}

function databaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL
  const file = path.join(root, "app/server/.env")
  const url = existsSync(file) && parseEnv(readFileSync(file, "utf8")).DATABASE_URL
  if (!url) throw new Error("Set DATABASE_URL, or put it in app/server/.env (npm run setup).")
  return url
}

/** Removes the accounts under `domain` and the courses only they teach; returns how many. */
async function clean(prisma, domain) {
  const email = { endsWith: domain }
  // Courses first: an upload log and a plan refuse to lose the person who wrote them.
  const courses = await prisma.course.deleteMany({
    where: { instructors: { some: { user: { email } }, every: { user: { email } } } },
  })
  await prisma.emailVerificationToken.deleteMany({ where: { email } })
  const users = await prisma.user.deleteMany({ where: { email } })
  return `${users.count} accounts, ${courses.count} courses`
}

/** A dropped connection must not leave test rows behind. */
async function cleanWithRetry(prisma, domain) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await clean(prisma, domain)
    } catch (err) {
      if (attempt === 4) throw err
      await new Promise((resolve) => setTimeout(resolve, 5_000))
    }
  }
}

/** What the journey expects of database/seed.ts: three accounts, and a course both instructors teach. */
async function createAccounts(prisma, domain) {
  for (const [name, title, role] of [
    ["admin", "ผู้ดูแลระบบทดสอบ", "ADMIN"],
    ["instructor1", "อาจารย์ผู้สอน 1", "INSTRUCTOR"],
    ["instructor2", "อาจารย์ผู้สอน 2", "INSTRUCTOR"],
  ])
    await prisma.user.create({
      data: { email: `${name}@${domain}`, name: title, role, emailVerifiedAt: new Date() },
    })
  await prisma.course.create({
    data: {
      code: `ONLINE-${domain.split(".")[0]}`,
      name: "ทดสอบผ่านอินเทอร์เน็ต",
      semester: 1,
      year: 2568,
      instructors: {
        create: [1, 2].map((n) => ({ user: { connect: { email: `instructor${n}@${domain}` } } })),
      },
    },
  })
}

/** The site must know a sign-in link stored in our database, or every later step fails. */
async function checkSameDatabase(prisma, api, email) {
  const token = randomBytes(32).toString("base64url")
  await prisma.emailVerificationToken.create({
    data: {
      email,
      tokenHash: createHash("sha256").update(token).digest("hex"),
      expiresAt: new Date(Date.now() + 600_000),
    },
  })
  const res = await fetch(`${api}/api/v1/auth/email-link/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token }),
    signal: AbortSignal.timeout(30_000),
  })
  if (!res.ok)
    throw new Error(
      `${api} refused a sign-in link stored in DATABASE_URL (${res.status}). ` +
        "The site probably uses another database: set DATABASE_URL to that one.",
    )
}

async function main() {
  // After `--`: arguments for Playwright.
  const { values: options, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      url: { type: "string" },
      api: { type: "string" },
      "read-only": { type: "boolean", default: false },
      clean: { type: "boolean", default: false },
    },
  })
  const site = origin(options.url)
  const api = origin(options.api) ?? site
  if (!site && (options["read-only"] || options.api))
    throw new Error("--read-only and --api need --url")

  if (site && !options.clean) {
    const smoke = spawnSync(process.execPath, ["scripts/smoke.mjs", api, site], {
      cwd: root,
      stdio: "inherit",
      env: { SMOKE_WAIT_MS: "60000", ...process.env },
    })
    if (smoke.status !== 0 || options["read-only"]) return smoke.status ?? 1
  }

  const url = databaseUrl()
  const prisma = new PrismaClient({ datasourceUrl: url })
  console.log(`Database: ${new URL(url).host}`)
  if (options.clean) {
    console.log(`Removed ${await clean(prisma, `.${DOMAIN}`)}`)
    return prisma.$disconnect()
  }

  const domain = `r${randomBytes(4).toString("hex")}.${DOMAIN}`
  // Ctrl+C stops the tests; this process stays to remove the accounts.
  let stopped = false
  process.on("SIGINT", () => (stopped = true))
  try {
    if (!site) await buildApps()
    if (stopped) return 130
    await createAccounts(prisma, domain)
    if (site) await checkSameDatabase(prisma, api, `instructor1@${domain}`)
    if (stopped) return 130
    return await playwright(["journey", ...positionals], {
      ...(site ? { E2E_SITE_URL: site, E2E_API_ORIGIN: api } : localAppEnv()),
      DATABASE_URL: url,
      E2E_ACCOUNT_DOMAIN: domain,
      E2E_ONLINE: "1",
    })
  } finally {
    try {
      console.log(`Removed ${await cleanWithRetry(prisma, `@${domain}`)}`)
    } catch (err) {
      console.error("Test rows are left behind. Run: npm run test:online -- --clean")
      throw err
    } finally {
      await prisma.$disconnect()
    }
  }
}

try {
  process.exitCode = await main()
} catch (err) {
  console.error(err.message)
  process.exitCode = 1
}

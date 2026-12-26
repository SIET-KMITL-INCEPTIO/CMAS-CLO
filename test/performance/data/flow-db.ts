/**
 * Database side of the workflow speed test (test/performance/perf-workflow.py), which
 * runs this file itself. The app has no "delete account" (it only suspends), so
 * the accounts a run created are removed here.
 *
 *   tsx test/performance/data/flow-db.ts ping          # round trip of one query, as JSON
 *   tsx test/performance/data/flow-db.ts clean <run>   # remove one run's rows, print what was left
 *   tsx test/performance/data/flow-db.ts clean all     # remove every run's rows (after a killed run)
 *
 * Touches only accounts under DOMAIN and courses named FLOW-* taught by them,
 * so it can share a database with real courses.
 */
import { PrismaClient } from "@prisma/client"

const prisma = new PrismaClient()

// .test is reserved (RFC 2606): no real mailbox can ever match.
const DOMAIN = "@flow.cmas.test"

async function ping() {
  await prisma.$queryRaw`SELECT 1` // opens the connection
  const ms: number[] = []
  for (let i = 0; i < 15; i++) {
    const started = performance.now()
    await prisma.$queryRaw`SELECT 1`
    ms.push(performance.now() - started)
  }
  return { rttMs: ms.sort((a, b) => a - b)[7] }
}

async function clean(run: string) {
  const prefix = run === "all" ? "" : `${run}-`
  const email = { startsWith: `flow-${prefix}`, endsWith: DOMAIN }
  const courses = {
    code: { startsWith: `FLOW-${prefix}` },
    instructors: { some: { user: { email } } },
  }
  const count = async () => ({
    Course: await prisma.course.count({ where: courses }),
    User: await prisma.user.count({ where: { email } }),
    AuthEvent: await prisma.authEvent.count({ where: { user: { email } } }),
    RefreshToken: await prisma.refreshToken.count({ where: { user: { email } } }),
    EmailVerificationToken: await prisma.emailVerificationToken.count({ where: { email } }),
  })
  const before = await count()
  // Courses first: an upload log and a plan refuse to lose the person who wrote them.
  await prisma.course.deleteMany({ where: courses })
  await prisma.emailVerificationToken.deleteMany({ where: { email } })
  await prisma.user.deleteMany({ where: { email } })
  return { before, after: await count() }
}

async function main() {
  if (process.env.NODE_ENV === "production") throw new Error("Refusing to run with production env.")
  const [mode, run] = process.argv.slice(2)
  if (mode === "ping") console.log(JSON.stringify(await ping()))
  else if (mode === "clean" && run && /^(all|[0-9a-f]{6})$/.test(run))
    console.log(JSON.stringify(await clean(run)))
  else throw new Error("usage: tsx test/performance/data/flow-db.ts ping | clean <run>|all")
}

main()
  .catch((error) => {
    console.error("flow-db failed:", error)
    process.exitCode = 1
  })
  .finally(async () => {
    await prisma.$disconnect()
  })

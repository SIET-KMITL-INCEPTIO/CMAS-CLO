#!/usr/bin/env node
/**
 * Playwright on a throwaway database:  npm run test:e2e:local [-- <playwright args>]
 *
 * `npm run test:e2e` writes to whatever DATABASE_URL points at and reuses a
 * server already on :3001, which on a developer's machine is `npm run dev` on
 * the shared database. This starts its own Postgres (Docker), server and
 * client on other ports, runs the tests, and removes the database.
 */
import { spawn, spawnSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")
const SERVER_PORT = "3191"
const CLIENT_PORT = "5191"
// Under node_modules: ignored by git and every linter.
const CLIENT_DIST = "node_modules/.e2e-dist"
const container = `cmas-e2e-${process.pid}`

const docker = (...args) => spawnSync("docker", args, { encoding: "utf8" })

function run(command, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, { cwd: root, shell: true, env: { ...process.env, ...env } })
    let output = ""
    child.stdout.on("data", (d) => (output += d))
    child.stderr.on("data", (d) => (output += d))
    child.on("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`${command}\n${output.slice(-3000)}`)),
    )
  })
}

async function startDatabase() {
  const args = ["-e", "POSTGRES_PASSWORD=postgres", "-e", "POSTGRES_DB=cmas_e2e"]
  const up = docker(
    "run",
    "-d",
    "--rm",
    "--name",
    container,
    ...args,
    "-p",
    "127.0.0.1::5432",
    "postgres:17",
  )
  if (up.status !== 0) throw new Error(`Docker is needed for the throwaway database.\n${up.stderr}`)
  const port = docker("port", container, "5432/tcp").stdout.trim().split(":").pop()
  // Over TCP: the temporary server of initdb listens on the unix socket only.
  for (let i = 0; i < 120; i++) {
    if (docker("exec", container, "pg_isready", "-h", "127.0.0.1").status === 0)
      return `postgresql://postgres:postgres@127.0.0.1:${port}/cmas_e2e`
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  throw new Error("Postgres was not ready after 60 s")
}

try {
  const database = startDatabase().then(async (url) => {
    const env = { DATABASE_URL: url, DIRECT_URL: url }
    await run("npx prisma migrate deploy --schema=database/schema.prisma", env)
    await run("npx tsx database/seed.ts", env)
    return env
  })
  // The API address is compiled into the client, so it gets a build of its own.
  const [env] = await Promise.all([
    database,
    run("npm run build:server"),
    run(`npm exec -w app/client -- vite build --outDir ${CLIENT_DIST} --emptyOutDir`, {
      VITE_API_URL: `http://localhost:${SERVER_PORT}`,
      // As in CI: with the id from .env, Google's own button would be tested too.
      VITE_GOOGLE_CLIENT_ID: "",
    }),
  ])
  const tests = spawnSync(
    "npx playwright test -c test/e2e/playwright.config.ts " + process.argv.slice(2).join(" "),
    {
      cwd: root,
      shell: true,
      stdio: "inherit",
      env: {
        ...process.env,
        ...env,
        JWT_SECRET: randomBytes(32).toString("hex"),
        GOOGLE_CLIENT_ID: "e2e.apps.googleusercontent.com",
        CORS_ORIGIN: `http://localhost:${CLIENT_PORT}`,
        RATE_LIMIT_MAX: "100000",
        AUTH_REFRESH_LIMIT_MAX: "1000",
        E2E_SERVER_PORT: SERVER_PORT,
        E2E_CLIENT_PORT: CLIENT_PORT,
        E2E_CLIENT_DIST: CLIENT_DIST,
        // The installed Chrome, so no browser has to be downloaded first.
        E2E_CHANNEL: process.env.E2E_CHANNEL ?? "chrome",
      },
    },
  )
  process.exitCode = tests.status ?? 1
} catch (err) {
  console.error(err.message)
  process.exitCode = 1
} finally {
  docker("rm", "-f", container)
}

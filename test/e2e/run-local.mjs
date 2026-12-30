#!/usr/bin/env node
/**
 * Playwright on a throwaway database:  npm run test:e2e:local [-- <playwright args>]
 *
 * `npm run test:e2e` writes to whatever DATABASE_URL points at and reuses a
 * server already on :3001, which on a developer's machine is `npm run dev` on
 * the shared database. This starts its own Postgres (Docker), server and
 * client on other ports, runs the tests, and removes the database.
 */
import { spawnSync } from "node:child_process"
import { buildApps, localAppEnv, playwright, run } from "./support/runner.mjs"

const container = `cmas-e2e-${process.pid}`

const docker = (...args) => spawnSync("docker", args, { encoding: "utf8" })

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
  const [env] = await Promise.all([database, buildApps()])
  process.exitCode = await playwright(process.argv.slice(2), { ...env, ...localAppEnv() })
} catch (err) {
  console.error(err.message)
  process.exitCode = 1
} finally {
  docker("rm", "-f", container)
}

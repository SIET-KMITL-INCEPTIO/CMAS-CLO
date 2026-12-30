/** What run-local.mjs and run-online.mjs share: building the apps and starting Playwright. */
import { spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..")
// Not 3001 and 5173: `npm run dev` may be running there.
const SERVER_PORT = "3191"
const CLIENT_PORT = "5191"
// Under node_modules: ignored by git and every linter.
const CLIENT_DIST = "node_modules/.e2e-dist"

export const LOCAL_SERVER = `http://localhost:${SERVER_PORT}`

/** Runs a command; its output is shown only when it fails. */
export function run(command, env = {}) {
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

export const buildApps = () =>
  Promise.all([
    run("npm run build:server"),
    // The API address is compiled into the client, so it gets a build of its own.
    run(`npm exec -w app/client -- vite build --outDir ${CLIENT_DIST} --emptyOutDir`, {
      VITE_API_URL: LOCAL_SERVER,
      // As in CI: with the id from .env, Google's own button would be tested too.
      VITE_GOOGLE_CLIENT_ID: "",
    }),
  ])

/** For the server and client that playwright.config.ts starts. */
export const localAppEnv = () => ({
  JWT_SECRET: randomBytes(32).toString("hex"),
  GOOGLE_CLIENT_ID: "e2e.apps.googleusercontent.com",
  CORS_ORIGIN: `http://localhost:${CLIENT_PORT}`,
  RATE_LIMIT_MAX: "100000",
  AUTH_REFRESH_LIMIT_MAX: "1000",
  E2E_SERVER_PORT: SERVER_PORT,
  E2E_CLIENT_PORT: CLIENT_PORT,
  E2E_CLIENT_DIST: CLIENT_DIST,
})

/** Resolves to Playwright's exit code. */
export function playwright(args, env) {
  return new Promise((resolve) => {
    const child = spawn("npx playwright test -c test/e2e/playwright.config.ts " + args.join(" "), {
      cwd: root,
      shell: true,
      stdio: "inherit",
      env: {
        ...process.env,
        ...env,
        // The installed Chrome, so no browser has to be downloaded first.
        E2E_CHANNEL: process.env.E2E_CHANNEL ?? "chrome",
      },
    })
    child.on("close", (code) => resolve(code ?? 1))
  })
}

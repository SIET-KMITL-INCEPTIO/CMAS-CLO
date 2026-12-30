import { defineConfig, devices } from "@playwright/test"

/**
 * E2E smoke against the BUILT apps: `app/server/dist` (NODE_ENV=test, see below) and `app/client/dist` through `vite preview`, on a
 * migrated + seeded Postgres. Run `npm run build` first.
 *
 * Needs DATABASE_URL (a throwaway database: the tests write to it), JWT_SECRET
 * (any 32+ chars; the tests sign tokens with it), GOOGLE_CLIENT_ID (any
 * value; Google is never called). CI sets all three in the e2e job.
 *
 * Plan: docs/markdown/dev/planning/ci-cd-plan.md §5.5
 */
// test/e2e/run-local.mjs moves both ports, so a run never reaches the `npm run dev` server.
const SERVER_PORT = process.env.E2E_SERVER_PORT ?? "3001"
const CLIENT_PORT = process.env.E2E_CLIENT_PORT ?? "5173"
const CLIENT_DIST = process.env.E2E_CLIENT_DIST ?? "dist"
const SERVER = `http://localhost:${SERVER_PORT}`
const CLIENT = `http://localhost:${CLIENT_PORT}`
// Both set by run-online.mjs. SITE: a deployed site is tested, so nothing is started here.
const SITE = process.env.E2E_SITE_URL
const ONLINE = process.env.E2E_ONLINE === "1"
const CI = Boolean(process.env.CI)
// The other browsers run browser.spec.ts alone: sign-in, routing, cookies and tabs are
// where browsers differ. Set E2E_ALL_BROWSERS=1 (CI does) and install them first.
const OTHER_BROWSERS = process.env.E2E_ALL_BROWSERS
  ? ([
      ["firefox", "Desktop Firefox"],
      ["webkit", "Desktop Safari"],
      ["mobile-chrome", "Pixel 7"],
      ["mobile-safari", "iPhone 14"],
    ] as const)
  : []

const inherited = Object.fromEntries(
  Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
)

export default defineConfig({
  testDir: "./tests",
  outputDir: "./test-results",
  forbidOnly: CI,
  // A smoke test that needs a retry to pass is a bug, not a pass (plan §5.3).
  retries: 0,
  // The tests share one database and one seeded admin.
  workers: 1,
  // Every query crosses the internet: slow is not wrong here (npm run perf:flow measures it).
  expect: { timeout: ONLINE ? 30_000 : 5_000 },
  reporter: CI
    ? [["github"], ["html", { outputFolder: "playwright-report", open: "never" }]]
    : "list",
  use: {
    baseURL: SITE ?? CLIENT,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"], channel: process.env.E2E_CHANNEL } },
    ...OTHER_BROWSERS.map(([name, device]) => ({
      name,
      testMatch: "browser.spec.ts",
      use: { ...devices[device] },
    })),
  ],
  webServer: SITE
    ? undefined
    : [
        {
          command: "node app/server/dist/index.js",
          cwd: "../..",
          url: `${SERVER}/api/v1/health`,
          // "test", not "production": production refuses a DATABASE_URL without
          // sslmode and a CORS_ORIGIN that isn't https (env.schema.ts), and the CI
          // Postgres and localhost have neither. The code under test is still the
          // compiled dist/.
          env: { ...inherited, NODE_ENV: "test", PORT: SERVER_PORT },
          reuseExistingServer: !CI,
          timeout: 60_000,
        },
        {
          command: `npm run preview -w app/client -- --port ${CLIENT_PORT} --strictPort --outDir ${CLIENT_DIST}`,
          cwd: "../..",
          url: CLIENT,
          reuseExistingServer: !CI,
          timeout: 60_000,
        },
      ],
})

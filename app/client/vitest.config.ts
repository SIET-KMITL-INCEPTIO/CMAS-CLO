import { defineConfig } from "vitest/config"
import react from "@vitejs/plugin-react-swc"
import path from "node:path"
import { fileURLToPath } from "node:url"

// Not import.meta.dirname — that needs Node >=20.11, but package.json engines
// allow any 20.x.
const rootDir = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  plugins: [react()],
  resolve: {
    // Mirrors the "@/*" alias in tsconfig.app.json so tests import the same way
    // components do.
    alias: { "@": path.resolve(rootDir, "./src") },
  },
  test: {
    name: "client",
    // happy-dom rather than jsdom: same API surface for component tests at a
    // fraction of the install and startup cost.
    environment: "happy-dom",
    globals: false,
    include: ["src/**/*.test.{ts,tsx}"],
    coverage: {
      provider: "v8",
      reporter: ["text", "html", "json-summary"],
      include: ["src/**/*.{ts,tsx}"],
      exclude: ["src/main.tsx", "src/vite-env.d.ts", "src/**/*.test.{ts,tsx}"],
      // Ratchet: what main measured on 2026-10-24 (one test file), 9/22/70 with F0–F6 merged, only
      // ever raised, toward dev.md §11.1 (client hooks 70%). Enforced by the
      // CI `unit` job. Lowering one needs a reason in the PR.
      // 2026-11-22 (refactor-plan.md P2): tests for the pieces split out of the five large pages took the
      // run from 10 / 71 / 26 to 22.8 / 81.3 / 40.5 (lines / branches / functions).
      // 2026-11-22 (P5): with the P4 parity test, 22.8 / 81.4 / 40.7; raised to the floor of that.
      // 2026-12-08 (vitest 5): v8 coverage counts branches and functions from the AST now, so the same
      // code and tests read lower. On develop: lines 34.0, functions 55.2, branches 84.5; new: 31.3, 26.2, 32.9. Floors below are that reading, rounded down;
      // the test count is unchanged (281). Ratchet from here.
      // 2026-12-31 (#222): users, grading and roster tests, and the ones before them, measure
      // 86.3 / 85.6 / 77.0 / 82.6 (lines / statements / functions / branches). Rounded down; functions one
      // lower, or the first new handler without a test would already fail.
      thresholds: { lines: 86, statements: 85, functions: 76, branches: 82 },
    },
  },
})

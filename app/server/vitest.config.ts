import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    name: "server",
    environment: "node",
    include: ["src/**/*.test.ts"],
    setupFiles: ["src/test/setup-env.ts"],
    // The *.db.test.ts files talk to a remote Supabase database: one request is
    // several round trips of 0.2–1 s, so 5 s is too tight for a multi-request case.
    // The *.db.test.ts files share one database and each clears the @cmas.test
    // accounts it made — in parallel they delete each other's users (401/404).
    fileParallelism: process.env.CMAS_DB_TESTS !== "1",
    testTimeout: process.env.CMAS_DB_TESTS === "1" ? 30_000 : 5_000,
    coverage: {
      provider: "v8",
      reporter: ["text", "html", "json-summary"],
      include: ["src/**/*.ts"],
      // Boot/wiring files and the Prisma singleton have no logic worth covering.
      exclude: [
        "src/index.ts",
        "src/modules/index.ts",
        "src/db/prisma.ts",
        "src/test/**",
        "src/**/*.test.ts",
      ],
      // Enforced by the CI `unit` job (npm run test:unit), which runs WITHOUT the
      // *.db.test.ts / isolation files, so these are unit-only numbers.
      // Ratchet: only ever raised. Main measured 74% lines on 2026-10-24; with F0–F6
      // merged it is 35%, because most of that code is covered by the *.db.test.ts
      // files, which this job does not run. Aim:
      // toward dev.md §11.1 (computation 90% · services 80% · validators 90%).
      // Lowering one needs a reason in the PR (ci-cd-plan.md §5.3).
      // 2026-11-22 (refactor-plan.md P0): characterization tests for the services took the
      // unit run from 45.3 / 86.8 / 33.7 to 69.5 / 91.1 / 54.2 (lines / branches / functions).
      // 2026-11-22 (P5): after P3 the unit run is 70.3 / 91.05 / 54.7; raised to the floor of that.
      // 2026-12-08 (vitest 5): v8 coverage counts branches and functions from the AST now, so the same
      // code and tests read lower. On develop: lines 70.9, functions 55.0, branches 91.5, src/lib branches 89.4; new: 69.5, 60.8, 74.1, 82.0. Floors below are that reading, rounded down;
      // the test count is unchanged (595). Ratchet from here.
      thresholds: {
        lines: 69,
        statements: 69,
        functions: 54,
        branches: 74,
        // jwt, env, response, errors; attainment and weights join when they land.
        "src/lib/**": { lines: 70, statements: 70, functions: 56, branches: 82 },
      },
    },
  },
})

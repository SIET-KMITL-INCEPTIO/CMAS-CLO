# CMAS — Course Monitoring and Assessment System (CLO System)

Tracks Course Learning Outcomes at course level: define CLOs, map them to assessment
activities, import scores from Excel, show attainment and at-risk students. A student team
project, and the documentation doubles as thesis material.

This file is the entry point, not a duplicate. Details live in:

- `README.md`: setup, commands, structure
- `docs/README.md`: how docs are organized (Thai). `docs/markdown/` is the source; `docs/html/` is generated
- `docs/markdown/dev/architecture/dev.md`: architecture, structure (§3), naming (§4), patterns
- `docs/markdown/rule/code-rule.md`: layer rules (Route → Controller → Service → Repository)
- `docs/markdown/dev/requirements/srs.md`: requirements (FR-xx / NFR-xx IDs cited in code comments)
- `docs/index-q/index-q.html`: single-file UI prototype, **ahead of the app**. `docs/diagrams/`, `docs/reference/db/mysql/index-q.sql` and the `build-*index-q*` scripts are derived from it; `index-q.sql` = `schema.prisma` + the prototype's proposed additions (README → "Two tracks")
- `docs/diagrams/CLAUDE.md`: diagrams show the **finished system** (to-be), drawn from the prototype, not from today's code
- `docs/markdown/dev/architecture/prototype-to-app.md`: what each page takes from the prototype vs the app, and what never to copy
- `app/client/src/features/README.md`, `app/server/src/modules/README.md`: per-feature file contract

**Source of truth is the current code.** When a doc disagrees with the code, trust the code
and fix the doc in the same change.

---

## Stack

|         |                                                                                                                                                                         |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Client  | React 19, TypeScript, Vite 7, Tailwind v4, React Router 7 (explicit route table in `pages.config.ts`), TanStack Query, Zustand (auth only), shadcn/ui, recharts, sonner |
| Server  | Fastify 5, TypeScript (NodeNext ESM: imports end in `.js`), Zod 4, jose (JWT), argon2                                                                                   |
| DB      | PostgreSQL (Supabase) via Prisma 6. Schema: `database/schema.prisma`                                                                                                    |
| Tooling | Node 24 LTS, npm workspaces (`app/client`, `app/server`), Vitest, Playwright, Stryker, ESLint, Prettier (skips `docs/`)                                                 |

Ports: client `5173`, server `3001`. Launch configs are in `.claude/launch.json`.

## Layout

```
app/client/src/features/<name>/   Page.page.tsx · Component.tsx · useXxx.ts · xxx.api.ts · xxx.types.ts
app/server/src/modules/<name>/    xxx.route.ts · xxx.controller.ts · xxx.service.ts · model.repository.ts · xxx.validator.ts
database/                         schema.prisma · migrations/ · seed.ts
test/                             e2e/ (Playwright on the production build, needs a throwaway Postgres) · performance/ (npm run perf*); see test/README.md
docs/                             markdown/ (source) · index-q/ (hand-written HTML: prototype, reports) · reference/ · diagrams/ (by type) · excel/ (by purpose) · pdf/
scripts/                          setup.mjs · build-*.py (diagram/workbook generators) · check-*.{py,js}
```

- **Same feature name on both sides.** `features/clos/` ↔ `modules/clos/`.
- A file moves to shared `components/`, `hooks/`, `lib/`, `types/` only when a second feature uses it.
- Server files are `kebab-case.<layer>.ts`. Client files follow React casing (`PascalCase.tsx`, `useX.ts`, `camelCase.api.ts`).
- Unit tests sit next to the file they cover (`x.test.ts`). Whole-system tests go in `test/`.

## Rules that matter

1. **Course scope is the only data boundary** (single-tenant since 2026-08-04). Every route declares
   `config: { access }`: `"public"`, `"authenticated"` or `{ cap }` from
   `modules/authorization/capabilities.ts` (a copy of the prototype's `PERM`, checked by a test).
   The server refuses to boot if a route declares nothing. `middlewares/access.middleware.ts` then
   verifies the token, reads the User row and the course side by side, and runs `authorize()`, which answers **404, never 403**, for a course the caller
   can't see: a 403 confirms the id exists. ADMIN sees every course but does no teaching work (D-1).
2. **The access hook re-reads the live User row on every request** (`readStanding` in `auth.middleware.ts`). Don't "optimize" it into trusting the JWT role claim.
3. **Services don't call `prisma` directly**; they go through a repository (code-rule §3).
   Repositories two modules share live in `app/server/src/repositories/`.
4. **Never rename or hand-edit a folder in `database/migrations/`.** Prisma records the names in
   the database. `0002_constraints_and_triggers` is hand-written SQL (CHECKs and triggers), and so is
   `0009_lock_down_supabase_data_api` (RLS on, no grants for Supabase's `anon`/`authenticated`: the
   app never uses the Data API, so a new table needs no policy, only the owner role).
   `prisma db push` silently drops it; always use `migrate`.
5. **Never edit `docs/html/`.** `npm run docs:build` deletes and regenerates it.
6. **`python scripts/check-doc-links.py`** (`npm run docs:links`, a CI step) fails on any broken relative link in tracked `.md` files. Run it after moving or renaming a doc.
7. **`python scripts/check-diagrams.py` re-runs the generator scripts** and compares output (step
   UML-4). It may rewrite tracked `.drawio` files, so check `git status` after running it. It
   currently exits 1 on known presentation warnings.
8. TypeScript strict, no `any`. Validate all input with Zod on the server. Excel uploads are
   validated row by row server-side.

## Commands

```bash
npm run setup            # idempotent: .env files, JWT secret, install, prisma generate
npm run dev              # client + server
npm run verify           # format:check + lint + typecheck + test + build (run before push)
npm run test:unit        # unit tests with enforced coverage (what CI's `unit` job runs)
npm run test:e2e         # Playwright smoke; run `npm run build` first, DATABASE_URL must be disposable
npm run test:online      # schema, every form and speed on Supabase (or `-- --url https://site`), compared with the latest local run; removes its own data
npm run test:report      # every suite on throwaway databases → reports/all-<time>/index.html (~1 h; -- --skip mutation)
npm run db:migrate:dev   # create + apply migration (pass --name snake_case_verb_noun)
npm run db:seed
npm run docs:build       # docs/markdown → docs/html
```

## CI

`.github/workflows/ci.yml` runs every job in parallel and ends in **`CI gate`**, the only check the
`main` ruleset requires. `nightly.yml` runs the slower scans at 02:00. Action `uses:` are pinned by
full SHA (zizmor fails the build otherwise); in-repo actions use `$/…`. Coverage and Stryker
thresholds are a ratchet: raise them, never lower them without a reason in the PR.
Plan and status: `docs/markdown/dev/planning/ci-cd-plan.md`.

## Git

Git Flow: **every branch is cut from and merged into `develop`**, never `main`. `main` takes only
`release/*` and `hotfix/*` (a CI job rejects anything else), and both are back-merged into `develop`.
`develop` is the default branch. Merge with merge commits, never squash or rebase. Both branches need a
PR, one approval and `CI gate`. Details: `docs/markdown/rule/git-rule.md`.

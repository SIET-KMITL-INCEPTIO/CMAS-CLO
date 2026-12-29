# docs/markdown/dev

Reference material for development, organized by topic. `system-documentation-2members.md`
is the overview doc and links out to the rest.

| Folder | Contents |
| --- | --- |
| `architecture/` | `dev.md` (stack, structure, conventions), `prototype-to-app.md` (what comes from `index-q.html` vs the app), `api-design.md`, `dfd.md`, `design-system.md`, `design-system-interaction.md`, `features-pages.md`, `db-capacity.md`, `threat-mitigations.md` |
| `requirements/` | `srs.md` (FR/NFR/CR), `course-role-permissions.md`, `objectives-hypotheses-evaluation.md`, `usecase-to-requirements.md` |
| `planning/` | `project-plan.md`, `sprint-plan-2026.md`, `finish-plan-2026-11.md`, `api-design-plan.md`, `frontend-plan.md`, `system-test-plan.md` (system test, gray box), `ci-cd-plan.md` (CI/CD และความปลอดภัยของ pipeline), `test-report-template.md` (แม่แบบรายงานผลทดสอบหกประเภท), `test-report-skill-plan.md` (แผน skill: เริ่ม CI → รายงาน), `pages-restyle-plan.md`, `pending-approval-and-display-settings-plan.md`, `mockup-feedback-plan.md`, `mockup-feedback-2026-10-19.md`, `office-addin-plan.md` (ข้อเสนอ Office Add-in แก้คะแนนใน Excel), `excel-sync-plan.md` (ซิงก์คะแนนจาก Excel: การใช้งาน ข้อจำกัด ความปลอดภัย) |
| `progress/` | Progress reports (`progress-report-*.md`), status snapshots (`status-YYYY-MM-DD.md`), `change-report-*.md`, `lessons-learned.md`, `final-exam-ipl1-script.md`, `pr-docs-refactor.md` (record of the docs refactor PR) |
| `thesis/` | `theory.md`, `thesis-toc.md`, `material.md`, `references-web.md`, `macro-references.md` (แหล่งอ้างอิงเรื่องการใช้ Macro), `black-box-test-cases.md` (กรณีทดสอบแบบกล่องดำจาก SRS) |
| `ux/` | `user-flow.md`, `index-q-ux-pass.md` |

`system-documentation-2members.md` stays at the top level as the entry-point summary.
`getting-started.md` (Thai) walks a new member from `git clone` to a running dev server.

File names use English kebab-case and Gregorian dates (`YYYY-MM-DD`), even when the content is in Thai.

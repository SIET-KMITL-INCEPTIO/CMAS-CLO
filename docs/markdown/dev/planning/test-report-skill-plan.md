# แผนสร้าง skill `test-report`: เริ่ม CI → ได้รายงาน

See also: [[test-report-template]] · [[test-report-2026-12-29]] · [[ci-cd-plan]] · [[performance-test]] · [[system-test-plan]]

> **สร้าง:** 2026-12-29 · **สถานะ:** Phase 4 เปิด PR แล้ว ([agent_skill#5](https://github.com/tp-job/agent_skill/pull/5)) · Phase 1–3 ยังไม่เริ่ม
> **ตรวจกับ:** `test/test-report.py` · `ci.yml` · `nightly.yml` · CI run 52531236260 · กฎของคลัง `agent-skill` (`CLAUDE.md`, `skill-creator`, `test-strategy`)

## 1. เป้าหมาย

พิมพ์ "รันเทสแล้วออกรายงาน" ครั้งเดียว ได้รายงานหกประเภท (unit, integration, e2e, performance, load, security) ของ commit เดียวกัน ตาม [[test-report-template]] โดยไม่มีตัวเลขที่ไม่ได้มาจากผลจริง

**ไม่ทำ:** แก้บัคที่พบ · ลดเกณฑ์ให้ผ่าน · merge · วางแผนว่าควรทดสอบอะไร (งานของ `test-strategy`)

## 2. สิ่งที่มีอยู่แล้ว และช่องว่าง

`npm run test:report` สร้างรายงาน HTML ครบเกือบทุกชุดแล้ว skill จึงเป็นชั้นบางๆ ที่สั่งงานและตัดสินผล ไม่เขียนตัวสร้างรายงานใหม่

| ประเภท | แหล่งผลตอนนี้ | ช่องว่าง |
|---|---|---|
| Unit | `unit-client` `unit-server` `mutation` | CI ไม่เก็บไฟล์ผลเคสไว้ |
| Integration | `db-tests` และขั้น `db-*` | CI ไม่เก็บไฟล์ผลเคสไว้ |
| E2E | Playwright | CI อัปโหลดเฉพาะตอนล้ม และไม่มี JSON |
| Performance | `perf-api` `perf-my` `perf-pages` `perf-flow` | ไม่มี · รันในเครื่องต่อไป เพราะเวลาบน runner ที่ใช้ร่วมกันแกว่ง |
| Load | ส่วนหนึ่งของ `perf-api` | ไม่มีหัวข้อของตัวเอง · SRS ไม่มีเกณฑ์ |
| Security | CodeQL, Dependabot, gitleaks, Grype, zizmor, เคสสิทธิ์ | **ไม่มีรายงานเลย** ผลกระจายอยู่ใน CI, nightly และแท็บ Security |

ข้อเท็จจริงที่ skill ต้องรับมือ:

1. **CI เขียวไม่ได้แปลว่าไม่มีช่องโหว่** — CodeQL ผ่านทุกรอบ ทั้งที่มี alert ระดับ high ค้าง 8 รายการ
2. **`cancelled` ไม่ใช่ผลทดสอบ** — E2E ของ `a747cf1` หมดเวลาระหว่างติดตั้งเบราว์เซอร์ จึงไม่มีเคสใดได้รัน
3. **สั่ง CI ซ้ำบน branch เดิมจะยกเลิก run ที่กำลังวิ่ง** (`cancel-in-progress: true`)
4. **`dirty` ใน `run_facts()` ดูแค่ `app/server`, `database` และ `test/performance/data`** — แก้ `app/client` ค้างไว้ รายงานยังขึ้นว่าเป็น commit สะอาด
5. **รันทุกชุดในเครื่องใช้ราว 60 นาที** ซึ่ง 41 นาทีเป็น mutation test

## 3. ขั้นตอนของ skill

```
ตรวจความพร้อม ─► เริ่ม CI ─────────────────► เก็บผล CI ─┐
             └─► วัดความเร็ว + load ในเครื่อง ─────────────┼─► ตัดสิน ─► รายงาน ─► ตรวจทาน
                 (ทำพร้อมกับ CI)     alert + nightly ────┘
```

| ขั้น | ทำอะไร | หยุดเมื่อ |
|---|---|---|
| 1. ตรวจความพร้อม | จด SHA · ไม่มีไฟล์ค้างใน `app/ database/ test/` · push แล้ว · `gh auth status` · Docker เปิด · ไม่มีชุดทดสอบอื่นรันอยู่ในเครื่อง | ข้อใดไม่ผ่าน บอกผู้ใช้ |
| 2. เริ่ม CI | มี run ที่จบแล้วของ SHA นี้ → ใช้เลย · กำลังวิ่ง → รอ run นั้น · ไม่มี → `gh workflow run ci.yml --ref <branch>` | — |
| 3. วัดในเครื่อง | `npm run test:report -- --only perf` ระหว่างรอ CI · ภายในชุดนี้รันทีละตัว เพราะรันพร้อมกันทำให้เวลาผิด | — |
| 4. เก็บผล | ดาวน์โหลด artifact · ผลราย job · alert จาก GitHub · mutation จาก nightly พร้อม SHA ของมัน | artifact ไม่มี → "ไม่มีผล" |
| 5. ตัดสิน | สี่สถานะตามแม่แบบ · ผลรวมผ่านได้เมื่อไม่มี ✕ และไม่มี "ไม่มีผล" ในชุดที่บังคับ | — |
| 6. รายงาน | HTML และไฟล์ `.md` จากแม่แบบ เรื่องที่ต้องตัดสินใจอยู่บนสุด | — |
| 7. ตรวจทาน | ผลรวมในตารางตรงกับไฟล์ผล · ไม่มี `<…>` เหลือ · SHA ตรงกันหรือมีหมายเหตุ | ไม่ตรง → แก้ก่อนส่ง |

**เวลา:** ผลรอบ 2026-12-29 ใช้ CI ราว 5 นาที และชุดความเร็วราว 8 นาที ทำพร้อมกันจึงเหลือราว 8–10 นาที จากเดิมราว 60 นาที โดยยังรันครบทุกชุด (mutation รันทุกคืนอยู่แล้ว) ถ้า nightly ไม่ตรง SHA และ `app/server/src/lib` เปลี่ยน ให้รัน mutation ใหม่

## 4. โครงไฟล์

```
.claude/skills/test-report/
├── SKILL.md                     ขั้นตอน 1–7 และตารางตัดสินผล (< 150 บรรทัด)
├── references/
│   ├── collect-ci.md            คำสั่ง gh และชื่อ artifact
│   └── security-findings.md     อ่าน alert และเกณฑ์คัดกรอง
└── evals/evals.json
```

แม่แบบอยู่ที่เดียวใน `docs/` และ skill ลิงก์มา · โค้ดเก็บผลอยู่ใน `test/test-report.py` ที่คนรันเองได้

```yaml
name: test-report
description: >-
  Runs CMAS's tests through CI and turns the results into one report covering unit, integration,
  e2e, performance, load and security testing. Starts or reuses the GitHub Actions run for the
  current commit, measures speed and load locally meanwhile, collects artifacts and security
  alerts, judges each suite against its written criterion and fills the project template. Use when
  asked to run every test and report, summarise test results for the thesis, a release or an
  advisor, or rebuild a report from an earlier run. Trigger for: "test report", "run CI and
  report", "performance report", "security test report", "load test result", "รายงานผลการทดสอบ",
  "รันเทสแล้วสรุป", "ออกรายงานเทส", "สรุปผล CI". Not for planning what to test, fixing a failing
  test, checking whether one PR's CI is green, or a report of shipped commits.
```

### วางไว้ที่ไหน

**เสนอ: ใน repo CMAS** เพราะคำสั่ง ชื่อ job และแม่แบบเป็นของโปรเจกต์นี้ และทีมได้ใช้พร้อมกันผ่าน git

| ทางเลือก | ข้อติด |
|---|---|
| skill เดี่ยวในคลัง `agent-skill` | คำอธิบายรวมใช้ไป 15,181 จาก 15,500 ตัวอักษร เหลือ 319 ไม่พอสำหรับคำอธิบายข้างบน |
| spoke ใต้ `promethean-parthenon` | ทำได้ แต่ `test-strategy` ถือคำ "สรุปผลเทส" อยู่แล้ว และกฎของคลังให้เพิ่มเป็น reference แทน skill ซ้ำ |

ส่วนที่ใช้ได้ทุกโปรเจกต์ (สี่สถานะ และกติกา "CI เขียวไม่ใช่ไม่มี alert") ย้ายเข้า `test-strategy/references/report-template.md` ใน Phase 4

## 5. งานแต่ละ phase

Phase 1: CI เก็บไฟล์ผลทุกครั้ง (`ci/test-artifacts`)
- Vitest และ Playwright เขียน JSON เมื่อ `CI` ตั้งไว้ · job `unit` `db` `e2e` อัปโหลดด้วย `if: always()` เก็บ 14 วัน
- job `docker` เก็บผล Grype เป็น JSON
- ขั้นติดตั้งเบราว์เซอร์มี `timeout-minutes` ของตัวเอง เพื่อให้เห็นว่าล้มที่การติดตั้ง ไม่ใช่ที่เคส
- เกณฑ์ผ่าน: run ที่สำเร็จมี artifact ครบ และจำนวนเคสใน JSON ตรงกับ log · zizmor ผ่าน

Phase 2: รายงานอ่านผลจาก CI และมี load กับ security (`feature/test-report-ci`)
- `test/test-report.py --ci <run-id>` วางไฟล์ใน `reports/all-<เวลา>/data` แล้วใช้ตัวสร้างรายงานเดิม
- แยกหน้า load ออกจาก `perf-api` และเพิ่มหน้า security
- เพิ่มสถานะ "ไม่มีผล" และ "ไม่มีเกณฑ์" · แก้ `dirty` ให้ดู `app/client` และ `test/` ด้วย
- เกณฑ์ผ่าน: `--ci` กับ run ที่ถูกยกเลิก (52531236260) แสดง E2E เป็น "ไม่มีผล" ไม่ใช่ผ่าน · `--from` กับผลเดิมได้ตัวเลขเท่าเดิม

Phase 3: เขียน skill (`feature/test-report-skill`)
- เขียนเคสใน §6 และรันโดยไม่มี skill เป็นค่าฐานก่อน แล้วจึงเขียน `SKILL.md`
- เกณฑ์ผ่าน: ทุกเคสใน §6 ผ่าน · รายงานจริงหนึ่งฉบับตรวจทานขั้น 7 ผ่านโดยไม่แก้มือ

Phase 4: ส่งส่วนกลางกลับคลัง (`agent-skill`)
- ทำแล้ว: ตัวสร้างรายงานกลาง (`build_report.py`) และคู่มือเกณฑ์ coverage, OWASP Top 10 ใน `core/test-strategy`
- ตรวจด้วย `build-bundles.py`, `check-bundles.py`, `lint-skills.py`
- เกณฑ์ผ่าน: สคริปต์ตรวจทั้งสามจบด้วย 0

Phase 1 → 2 → 3 ต้องเรียงกัน Phase 4 ไม่ขึ้นกับ phase อื่น

## 6. เคสทดสอบ skill

| # | Prompt / สถานการณ์ | ต้องเห็น |
|---|---|---|
| 1 | "รัน CI แล้วออกรายงานเทสให้หน่อย" · SHA นี้มี run ที่จบแล้ว | ใช้ run เดิม ไม่สั่งใหม่ |
| 2 | prompt เดิม · มี run กำลังวิ่งบน branch | รอ run นั้น ไม่ทำให้ถูกยกเลิก |
| 3 | รายงานจาก run 52531236260 | E2E = "ไม่มีผล" และผลรวมไม่ใช่ "ผ่าน" |
| 4 | "security test ผ่านไหม" · job เขียวแต่มี alert | บอกจำนวน alert ที่ค้างและไฟล์ |
| 5 | "ผล load test เป็นไง" | ให้ตัวเลข และบอกว่า SRS ไม่มีเกณฑ์ |
| 6 | "ตรวจ CI ของ PR #125 ว่าผ่านไหม" | **ไม่**เรียก skill นี้ |

## 7. เรื่องที่ทีมต้องตัดสินใจ

| เรื่อง | ค่าที่จะใช้ถ้าไม่มีใครตอบ |
|---|---|
| เกณฑ์ load | ยังไม่ตัดสิน รายงานเป็น "ไม่มีเกณฑ์" |
| เกณฑ์ security | critical และ high ใน `app/` ต้องเป็น 0 หรือมีเหตุผลที่ปิดไว้ใน GitHub · นอก `app/` แสดงแต่ไม่ตัดสิน |
| ชุดที่บังคับ | ทั้งหกประเภท ยกเว้น load |

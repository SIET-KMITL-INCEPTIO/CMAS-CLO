# API Design & Endpoint Specification

See also: [[srs]] · [[dev]] · [[features-pages]] · [[schema]] · [[dfd]] · [[objectives-hypotheses-evaluation]]

## ระบบติดตามและประเมินผลลัพธ์การเรียนรู้ที่คาดหวังระดับรายวิชา (CLO System / CMAS)

> **Version:** 1.1.0 (Draft) | **Created:** 2026-08-06 | **Updated:** 2026-09-26
> **Baseline:** [[srs]] v2.4.0 (single-tenant) · `database/schema.prisma` (**19 models · migration 0001–0010**) ·
> `app/server/src/` (Fastify 5 — **implement แล้ว 4 endpoint**: `GET /health` · `POST /auth/google` · `GET /users` · `PATCH /users/:id/approve` · ที่เหลือใน §3 ยังเป็น contract)
> **สถานะ:** Draft — เป็น **contract** ระหว่าง client กับ server ก่อนเริ่ม implement Sprint 1
> **2026-11-18 (แผน API ทั้งระบบ):** รายการ endpoint ฉบับใช้งานคือ [CMAS-API-Endpoints.xlsx](../../../excel/api/CMAS-API-Endpoints.xlsx) (**83 endpoint** · ทำแล้วครบ 83 (4 ตัวสุดท้าย 2026-11-19) · สร้างจาก `scripts/build-api-endpoints-workbook.py`) · ตาราง §3.1–§3.8 เป็นรายการ ณ v1.1 และ §3.8 · ที่เพิ่มหลังจากนั้นอยู่ที่ §3.9 · ความสัมพันธ์ use case → endpoint ครบ 49 ข้ออยู่ที่ §3.10 · convention §1–§2 ใช้ตามเดิม ([[api-design-plan]] §1)
>
> **v1.1.0 (2026-09-26) — ตามโมเดลข้อมูลหลัง migration `0005`–`0007`:** ไม่มี `CourseRole` (ผู้สอนสิทธิ์เท่ากัน — D1) ·
> เกณฑ์ผ่าน CLO อยู่ที่ `Course.cloPassMark` แทน `CLO.threshold` (E1) · `CLO` / `BehavioralObjective` มี `weight` กรอกเองได้ (E2) ·
> `AssessmentCriteria` ผูก Activity ↔ **จุดประสงค์** ไม่ใช่ CLO และไม่มี `ObjectiveAssessment` แล้ว (0006) · `Activity` มี `type` /
> `assessmentMethod` / `passMark` / `criteriaNote` · `User.status` + `PATCH /users/:id/approve` (FR-08b) · ไม่มี endpoint
> `PUT /criteria/:criteriaId/objectives` อีกต่อไป · ช่องว่าง G-6 / G-7 ปิดแล้ว ดู §12
>
> เอกสารนี้เป็น source of truth ของ **หน้าตา API** — [[srs]] เป็น source of truth ของ
> **requirement** และ `schema.prisma` เป็น source of truth ของ **data**
> เมื่อทั้งสามฝั่งขัดกัน ให้ยึด `schema.prisma` → [[srs]] → เอกสารนี้ ตามลำดับ

---

## สารบัญ

1. [หลักการออกแบบ](#1-หลักการออกแบบ)
2. [Convention ร่วมของทุก endpoint](#2-convention-ร่วมของทุก-endpoint)
3. [ตาราง Endpoint ทั้งหมด (สรุป)](#3-ตาราง-endpoint-ทั้งหมด-สรุป)
4. [Auth & Users](#4-auth--users)
5. [Course & Instructor Assignment](#5-course--instructor-assignment)
6. [CLO & Behavioral Objectives](#6-clo--behavioral-objectives)
7. [Activity & Assessment Criteria](#7-activity--assessment-criteria)
8. [Student Roster](#8-student-roster)
9. [Score Entry, Import/Export & Upload Log](#9-score-entry-importexport--upload-log)
10. [Dashboard & Reports](#10-dashboard--reports)
11. [Traceability: FR → Endpoint](#11-traceability-fr--endpoint)
12. [ช่องว่างที่ต้องแก้ในโค้ดปัจจุบัน](#12-ช่องว่างที่ต้องแก้ในโค้ดปัจจุบัน)

---

## 1. หลักการออกแบบ

### 1.1 กฎ 5 ข้อที่ทุก endpoint ต้องทำตาม

| # | กฎ | ที่มา |
|---|---|---|
| **A-1** | **Resource-based, noun plural, kebab-case** — ห้ามมี verb ใน URL (`/getCourse` ❌) ยกเว้น action endpoint ที่ไม่ใช่ CRUD จริง ๆ (`/clos/reorder`, `/scores/import/preview`) | [[dev]] §4.5 |
| **A-2** | **ทุก route ที่รับ `:courseId` ต้องเรียก `assertCourseAccess()` ก่อนแตะข้อมูลใด ๆ** — ผิดแล้วได้ **404 ไม่ใช่ 403** | NFR-07 · `modules/authorization/authorization.service.ts` · route ประกาศ `config.access` แล้ว `middlewares/access.middleware.ts` เรียก `authorize()` ให้ |
| **A-3** | **Leaf resource (`:cloId`, `:activityId`, `:studentId`, ...) ต้อง resolve หา `courseId` ก่อน แล้วจึง `assertCourseAccess()`** — id ที่ client ส่งมาไม่เคยเป็นหลักฐานว่ามีสิทธิ์ | NFR-07 |
| **A-4** | **ทุก request body / query / params ผ่าน Zod** ก่อนถึง service ห้ามเชื่อ input ดิบ | NFR-13 · SRS §5.2 |
| **A-5** | **ทุกการเขียนหลายแถวอยู่ใน `prisma.$transaction` เดียว** — สำเร็จทั้งหมดหรือไม่สำเร็จเลย (ยกเว้น import ที่ FR-68 บังคับให้ commit เฉพาะแถวที่ผ่าน) | NFR-11 · FR-63 |

### 1.2 การจัดกลุ่ม route — collection ซ้อนใต้ course, item อยู่ระดับบนสุด

```
GET    /api/v1/courses/:courseId/clos       ← collection: scope มาจาก URL ตรง ๆ
PATCH  /api/v1/clos/:cloId                  ← item: resolve courseId จาก cloId ก่อน (A-3)
```

เหตุผล: ถ้าใช้ path ซ้อนเต็ม (`/courses/:courseId/clos/:cloId/objectives/:objectiveId`)
client ต้องพก id ทุกชั้นติดตัวไปหมด ทั้งที่ `objectiveId` เพียงตัวเดียวก็ resolve
ขึ้นไปถึง course ได้ที่ฝั่ง server อยู่แล้ว — และการ resolve นั้น**บังคับ** ตาม A-3
จึงไม่ได้แลกความปลอดภัยกับความสั้น

โครงสร้างนี้ตรงกับ route file ที่ตั้งไว้แล้วใน `modules/index.ts`
(`/auth` · `/users` · `/courses` · `/clos` · `/excel` · `/dashboard`)

---

## 2. Convention ร่วมของทุก endpoint

### 2.1 Base URL

```
/api/v1
```

⚠ ปัจจุบัน `registerRoutes()` ยัง register โดยไม่มี prefix นี้ — ดู §12

### 2.2 Response envelope ([[dev]] §9.1)

```jsonc
// สำเร็จ (single)
{ "success": true, "data": { "id": "clxxx", "code": "90641001" } }

// สำเร็จ (list + pagination)
{
  "success": true,
  "data": [ /* ... */ ],
  "meta": { "total": 35, "page": 1, "perPage": 20 }
}

// ผิดพลาด
{
  "success": false,
  "message": "รหัสวิชานี้มีอยู่แล้วในภาคเรียนนี้",
  "errors": { "fieldErrors": { "code": ["ต้องไม่ซ้ำ"] } }
}
```

`message` ต้องเป็น**ภาษาไทย บอกสาเหตุและวิธีแก้** ห้าม stack trace / รหัส error ดิบ (NFR-10)

### 2.3 HTTP status ที่ระบบนี้ใช้

| Code | ใช้เมื่อ | ตัวอย่างในระบบนี้ |
|---|---|---|
| `200` | GET / PATCH / PUT / DELETE สำเร็จ | ดึงรายการ CLO |
| `201` | POST สร้าง resource สำเร็จ | สร้างรายวิชา |
| `400` | Zod validation ล้มเหลว / body ผิดรูป | `semester: 9` |
| `401` | ไม่มี token / token หมดอายุ / บัญชีถูกปิด | `isActive = false` (FR-03) |
| `403` | มี token แต่ **role** ไม่พอ | INSTRUCTOR ยิง `POST /users` |
| `404` | ไม่พบ **หรือไม่มีสิทธิ์เข้าถึงรายวิชานั้น** | INSTRUCTOR ยิง courseId ของเพื่อน (NFR-07) |
| `409` | ชนกับ unique constraint | `(code, semester, year, section)` ซ้ำ · `studentCode` ซ้ำในวิชา |
| `422` | ผ่าน schema แล้วแต่ผิด **business rule** | `score > maxScore` · ลบผู้สอนคนสุดท้ายของรายวิชา |
| `429` | Rate limit | login ผิดเกิน 5 ครั้ง/15 นาที (FR-04) |
| `503` | บริการภายนอกที่ endpoint ต้องใช้ยังไม่ได้ตั้งค่า | `POST /auth/email-link` บน production ที่ไม่มี `SMTP_URL` (FR-07) |
| `500` | ไม่คาดคิด | — |

> **`403` vs `404` — จุดที่พลาดกันบ่อยที่สุดในระบบนี้**
> `403` = "คุณเป็น INSTRUCTOR แต่ endpoint นี้ต้องเป็น ADMIN" (เรื่อง role ล้วน ๆ)
> `404` = "รายวิชานี้ไม่มีอยู่ **หรือ** ไม่ใช่ของคุณ" — สองกรณีนี้ต้องแยกไม่ออกจากภายนอก
> เพราะ 403 บนรายวิชาของเพื่อนคือการยืนยันว่า id นั้นมีจริง = enumeration oracle (NFR-07)

### 2.4 Query parameter มาตรฐานของ endpoint แบบ list

| Param | ชนิด | Default | หมายเหตุ |
|---|---|---|---|
| `page` | int ≥ 1 | 1 | |
| `perPage` | int 1–100 | 20 | เกิน 100 → 400 |
| `q` | string | — | ค้นหาแบบ contains, case-insensitive |
| `sort` | string | ตามที่แต่ละ resource กำหนด | รูปแบบ `field:asc` / `field:desc` |

### 2.5 Auth header

```
Authorization: Bearer <accessToken>
```

`/health` · `/auth/google` · `/auth/email-link` · `/auth/email-link/verify` · `/auth/refresh` เท่านั้นที่ไม่ต้องใช้ (SRS §5.2)

### 2.6 การเขียนคอลัมน์ตัวเลข

- `credits` / `lectureHours` / `practiceHours` / `selfStudyHours` เป็น `Decimal` ใน DB
  → **ส่งออกเป็น string** ใน JSON (`"3.0"`) เพื่อไม่ให้เสียความละเอียดจาก float ของ JS
- ค่าที่คำนวณได้ (attainment, cloScore, totalScore) ส่งเป็น `number` **ไม่ปัดเศษ**
  ฝั่ง client ปัด 2 ตำแหน่งตอนแสดงผลเท่านั้น (CR-07)
- "ยังไม่ประเมิน" = `null` เสมอ **ห้ามส่ง 0** (FR-62, FR-84)

---

## 3. ตาราง Endpoint ทั้งหมด (สรุป)

> **Role** = role ขั้นต่ำที่เข้าได้ · **Scope** = ต้องเรียก `assertCourseAccess()` หรือไม่
>
> ⚠ **อ่านคอลัมน์ Role อย่างไร (แก้ 2026-09-26)** — คอลัมน์ Role ในตารางรู้จักแค่ `ADMIN` กับ `any` · หลัง D1 ไม่มีบทบาทในรายวิชาแล้ว
> ทุกแถวที่เขียนว่า **`any` + Scope ✅ ต้องอ่านเป็น "ผู้สอนที่ถูกมอบหมายรายวิชานั้น ผ่าน `assertCourseAccess()`"** —
> ผู้สอนทุกคนของรายวิชามีสิทธิ์เท่ากัน (รวมแก้ CLO · ตั้งค่ารายวิชา · ตัดเกรด) · `ADMIN` ผูกคนเข้ารายวิชาและจัดการบัญชี ไม่ทำงานภายในรายวิชาแทนผู้สอน ·
> เมทริกซ์ปัจจุบันอยู่ที่ [course-role-permissions.md](../requirements/course-role-permissions.md) (ส่วนหัว) และ SEC-6 กำหนดว่า
> **การตรวจฝั่งหน้าจอเป็น UX ล้วน ๆ · API ต้องตรวจซ้ำทุกข้อ ไม่มีข้อยกเว้น**
>
> สองแถวที่ควรระวัง: `POST /courses` = **ADMIN หรือ INSTRUCTOR ที่บัญชียังใช้งานอยู่** (P17 · FR-22c) · endpoint นี้ไม่มี `courseId` ให้
> `assertCourseAccess()` ตรวจ · ผู้สร้างต้องถูกเพิ่มเป็นผู้สอนของรายวิชาใหม่ **ใน transaction เดียวกับการสร้าง** ไม่อย่างนั้นจะเกิดวิชาที่ไม่มีใครดูแล ·
> `DELETE /courses/:courseId` = ADMIN หรือผู้สอนของวิชานั้น (P16)

### 3.1 Auth & Users — 13 endpoints (**implement แล้วครบ 13**)

> สถานะ: ✅ = มีใน `app/server/src/modules/` แล้ว · 📝 = ออกแบบแล้ว ยังไม่เขียนโค้ด (§3.9) · ⬜ = contract ยังไม่ทำ · ปัจจุบันเข้าสู่ระบบได้ทาง Google อย่างเดียว
> (`POST /auth/google` — ตรวจ ID token ที่เซิร์ฟเวอร์ FR-08) · ลิงก์อีเมล (`/auth/email-link`) ✅ 2026-11-16 · ระบบไม่มีรหัสผ่าน (ตัด 2026-11-10)

| | Method | Path | Role | Scope | FR |
|---|---|---|---|---|---|
| ✅ | POST | `/auth/google` | — | — | FR-01, FR-08 |
| ✅ | POST | `/auth/email-link` | — | — | FR-01, FR-07 |
| ✅ | POST | `/auth/email-link/verify` | — | — | FR-01, FR-07, FR-08 |
| ✅ | POST | `/auth/refresh` | — | — | FR-01 |
| ✅ | POST | `/auth/logout` | any | — | FR-01 |
| ✅ | GET | `/auth/me` | any | — | NFR-19 |
| ✅ | PATCH | `/auth/me` | any | — | FR-119 · แก้ชื่อของตัวเอง อีเมลแก้ไม่ได้ |
| ✅ | GET | `/users` (`?status=PENDING` หรือ `ACTIVE`) | ADMIN | — | FR-05, FR-08b |
| ✅ | PATCH | `/users/:id/approve` | ADMIN | — | FR-08b |
| ✅ | POST | `/users` | ADMIN | — | FR-05 |
| ✅ | GET | `/users/:userId` | ADMIN | — | FR-05 |
| ✅ | PATCH | `/users/:userId` | ADMIN | — | FR-05 |
| ✅ | PATCH | `/users/:userId/status` | ADMIN | — | FR-03, FR-06 |

> ที่ implement แล้วใช้ `:id` ไม่ใช่ `:userId` · ยังไม่มี prefix `/api/v1` (G-1)

### 3.2 Course — 9 endpoints (ไม่นับ PATCH instructors ที่ยกเลิก)

| Method | Path | Role | Scope | FR |
|---|---|---|---|---|
| GET | `/courses` | any | filter ในตัว | FR-24, FR-25 |
| POST | `/courses` | ADMIN | — | FR-20, FR-21, FR-27, FR-28 |
| GET | `/courses/:courseId` | any | ✅ | FR-25 |
| PATCH | `/courses/:courseId` | any | ✅ | FR-20, FR-47 |
| DELETE | `/courses/:courseId` | ADMIN · ผู้สอนของวิชานั้น | ✅ | FR-26 |
| GET | `/courses/:courseId/impact` | any | ✅ | FR-26 |
| GET | `/courses/:courseId/instructors` | any | ✅ | FR-22 |
| POST | `/courses/:courseId/instructors` | ADMIN · ผู้สอนของวิชานั้น | ✅ | FR-22, FR-23 |
| — | ~~`PATCH /courses/:courseId/instructors/:userId`~~ — **ยกเลิก** ไม่มี `role` ให้แก้ (D1) | | | |
| DELETE | `/courses/:courseId/instructors/:userId` | ADMIN · ผู้สอนของวิชานั้น | ✅ | FR-23 |

### 3.3 CLO & Behavioral Objectives — 9 endpoints

| Method | Path | Role | Scope | FR |
|---|---|---|---|---|
| GET | `/courses/:courseId/clos` | any | ✅ | FR-30, FR-32 |
| POST | `/courses/:courseId/clos` | any | ✅ | FR-30, FR-31 |
| PATCH | `/courses/:courseId/clos/reorder` | any | ✅ | FR-31 |
| PATCH | `/clos/:cloId` | any | ✅ (resolve) | FR-30 |
| DELETE | `/clos/:cloId` | any | ✅ (resolve) | FR-36 |
| GET | `/clos/:cloId/objectives` | any | ✅ (resolve) | FR-33 |
| POST | `/clos/:cloId/objectives` | any | ✅ (resolve) | FR-33 |
| PATCH | `/objectives/:objectiveId` | any | ✅ (resolve) | FR-33 |
| DELETE | `/objectives/:objectiveId` | any | ✅ (resolve) | FR-33 |

### 3.4 Activity & Assessment Criteria — 7 endpoints

| Method | Path | Role | Scope | FR |
|---|---|---|---|---|
| GET | `/courses/:courseId/activities` | any | ✅ | FR-40, FR-43 |
| POST | `/courses/:courseId/activities` | any | ✅ | FR-40, FR-41 |
| PATCH | `/courses/:courseId/activities/reorder` | any | ✅ | FR-42 |
| PATCH | `/activities/:activityId` | any | ✅ (resolve) | FR-40, FR-41 |
| DELETE | `/activities/:activityId` | any | ✅ (resolve) | FR-40 |
| GET | `/courses/:courseId/criteria` | any | ✅ | FR-44, FR-45, FR-48 |
| PUT | `/courses/:courseId/criteria` | any | ✅ | FR-44, FR-45, FR-46 |
| — | ~~`PUT /criteria/:criteriaId/objectives`~~ — **ยกเลิก (0006)** ไม่มี `ObjectiveAssessment` · เมทริกซ์ผูกจุดประสงค์ตรงที่ `PUT /courses/:courseId/criteria` | | | |

### 3.5 Student Roster — 7 endpoints

| Method | Path | Role | Scope | FR |
|---|---|---|---|---|
| GET | `/courses/:courseId/students` | any | ✅ | FR-50 |
| POST | `/courses/:courseId/students` | any | ✅ | FR-50, FR-51 |
| PATCH | `/students/:studentId` | any | ✅ (resolve) | FR-50 |
| DELETE | `/students/:studentId` | any | ✅ (resolve) | FR-53 |
| GET | `/courses/:courseId/students/template` | any | ✅ | FR-52 |
| POST | `/courses/:courseId/students/import/preview` | any | ✅ | FR-52, FR-67 |
| POST | `/courses/:courseId/students/import/commit` | any | ✅ | FR-52, FR-68 |

### 3.6 Score & Excel — 8 endpoints

| Method | Path | Role | Scope | FR |
|---|---|---|---|---|
| GET | `/courses/:courseId/scores` | any | ✅ | FR-60, FR-62, FR-64 |
| PUT | `/courses/:courseId/scores` | any | ✅ | FR-61, FR-62, FR-63 |
| GET | `/courses/:courseId/scores/template` | any | ✅ | FR-66 |
| POST | `/courses/:courseId/scores/import/preview` | any | ✅ | FR-67, FR-69 |
| POST | `/courses/:courseId/scores/import/commit` | any | ✅ | FR-68, FR-71 |
| GET | `/courses/:courseId/scores/export` | any | ✅ | FR-70 |
| GET | `/courses/:courseId/uploads` | any | ✅ | FR-71, FR-72 |
| GET | `/uploads/:uploadId/errors` | any | ✅ (resolve) | FR-68, FR-72 |

### 3.7 Dashboard & Reports — 5 endpoints

| Method | Path | Role | Scope | FR |
|---|---|---|---|---|
| GET | `/dashboard/overview` | any | filter ในตัว | FR-80 |
| GET | `/courses/:courseId/dashboard/attainment` | any | ✅ | FR-81, FR-82, FR-84 |
| GET | `/courses/:courseId/dashboard/at-risk` | any | ✅ | FR-83 |
| GET | `/courses/:courseId/dashboard/students/:studentId` | any | ✅ | FR-85, FR-86 |
| GET | `/courses/:courseId/dashboard/export` | any | ✅ | FR-87 |

### 3.8 Endpoint ที่เพิ่มหลัง v1.1 และทำแล้ว (2026-10-22)

> มาจาก [api-design-plan](../planning/api-design-plan.md) §5 · รายละเอียด request/response อยู่ในแผ่น `Design` ของ
> [CMAS-API-Endpoints.xlsx](../../../excel/api/CMAS-API-Endpoints.xlsx) · ย้ายแถวเข้าตารางนี้เมื่อโค้ดลงแล้วเท่านั้น

| Method | Path | Role | Scope | FR |
|---|---|---|---|---|
| GET | `/users/:userId/auth-events` | ADMIN | — | FR-22b, UC 1.6 |
| GET | `/users/instructors` | ADMIN · INSTRUCTOR | — | FR-22 (G1, [[frontend-plan]]) |
| POST | `/courses/:courseId/duplicate` | ADMIN · INSTRUCTOR | ✅ (ตรวจใน service) | ต้นแบบ |
| POST | `/activities/:activityId/duplicate` | any | ✅ (resolve) | ต้นแบบ |
| PUT | `/courses/:courseId/group-weights` | any | ✅ | ต้นแบบ N1/N2 |
| POST | `/activities/:activityId/close` | any | ✅ (resolve) | CR-05.1 |
| POST | `/activities/:activityId/reopen` | any | ✅ (resolve) | CR-05.1 |
| POST | `/students/:studentId/withdraw` | any | ✅ (resolve) | CR-05.1 |
| POST | `/students/:studentId/restore` | any | ✅ (resolve) | CR-05.1 |
| PUT | `/students/:studentId/remediation-plans/:cloId` | any | ✅ (resolve) | ต้นแบบ 5.7 |
| DELETE | `/students/:studentId/remediation-plans/:cloId` | any | ✅ (resolve) | ต้นแบบ 5.7 |
| GET | `/courses/:courseId/score-changes` | any | ✅ | NFR-16 |
| GET | `/courses/:courseId/grading` | any | ✅ | FR-90, FR-97 |
| PUT | `/courses/:courseId/grade-bands` | any | ✅ | FR-91, FR-92 |
| POST | `/courses/:courseId/grading/run` | any | ✅ | FR-94, FR-96 |
| DELETE | `/courses/:courseId/grading` | any | ✅ | CR-11 |
| PUT | `/students/:studentId/grade-override` | any | ✅ (resolve) | FR-95 |
| DELETE | `/students/:studentId/grade-override` | any | ✅ (resolve) | FR-95 |
| GET | `/courses/:courseId/grades/export` | any | ✅ | FR-87 |
| GET | `/events` | any | filter ต่อผู้ฟัง (ส่งแค่ `courseId`) | อัปเดตสด (2026-10-23) |
| GET | `/courses/:courseId/dashboard/summary` | any | ✅ | FR-81…FR-84 · หน้าภาพรวมในคำขอเดียว (2026-10-24) |
| GET | `/courses/:courseId/dashboard/students` | any | ✅ | FR-85 · ตารางผลทั้งชั้นในคำขอเดียว (2026-10-24) · ต่อคน: `totalScore` `complete` `coursePassed` `assessedWeight` ให้คอลัมน์ "รวม (%)" ของตารางคะแนน (#33) |

**รวม 57 endpoints** ใน §3.1–§3.7 (+ `/health` ที่มีแล้ว) · §3.8 นับแยก

### 3.9 Endpoint ที่ออกแบบเพิ่มจาก use case (ออกแบบ 2026-11-18 · ทำแล้ว 2026-11-19)

> ตรวจ use case 49 ข้อใน [index-q-usecase.drawio](../../../diagrams/usecase/index-q-usecase.drawio) กับ endpoint ที่มี พบ use case ที่ไม่มี endpoint รองรับ 3 ข้อ (1.1 · 2.9 · 7.4) ·
> รายละเอียด request/response อยู่ในแผ่น `Design` ของ Excel · ทดสอบด้วย ST-AUTH-10 · ST-COURSE-07, 08 · ST-IMP-07 ใน [[system-test-plan]]

| | Method | Path | Role | Scope | UC |
|---|---|---|---|---|---|
| ✅ | POST | `/users` (ย้ายจาก "หลัง v1" เพราะ UC 1.1 อยู่ในไดอะแกรม) | ADMIN | — | 1.1 · 1.4 |
| ✅ | GET | `/courses/:courseId/students/export` | ผู้สอนของวิชา | ✅ | 7.4 |
| ✅ | POST | `/courses/copy-level/preview` | ADMIN · ผู้สอน | — (กรองตามสิทธิ์ใน service) | 2.9 |
| ✅ | POST | `/courses/copy-level/commit` | ADMIN · ผู้สอน | — (ตรวจทีละวิชา) | 2.9 |

ข้อกำหนดของแต่ละตัว:

- **`POST /users`** — ADMIN ระบุ `email` `name` `role` · บัญชีเป็น `ACTIVE` ทันที (ผู้ดูแลรับรองอีเมลแล้ว) · ไม่มีรหัสผ่านให้ตั้ง (D-5) · เจ้าของเข้าด้วย Google หรือลิงก์อีเมล ซึ่งจับคู่อีเมลแบบไม่สนตัวพิมพ์ จึงไม่เกิดบัญชีซ้ำ · อีเมลซ้ำ → 409
- **`GET …/students/export`** — Excel รายชื่อ (รหัสเป็นข้อความ · สถานะปกติ/ถอน) ไม่มีคะแนน
- **`POST /courses/copy-level/preview`** — รับชั้นปี 1–4 · ปีต้นทาง · ปีปลายทาง (ค่าตั้งต้นต้นทาง + 1) · คืนรายการวิชาตามแผนการเรียนพร้อมกลุ่มและคำเตือน ไม่เขียนข้อมูล · แผนการเรียน (40 วิชา) เป็นไฟล์ค่าคงที่ `lib/study-plan.ts` ไม่เพิ่มตาราง
- **`POST /courses/copy-level/commit`** — รับรายการวิชาที่ผู้ใช้ติ๊ก · คัดลอกทีละวิชา (แต่ละวิชา 1 transaction) ด้วยตรรกะเดียวกับ `POST /courses/:id/duplicate` · ข้ามวิชาที่ซ้ำหรือไม่มีสิทธิ์พร้อมเหตุผล · ไม่คัดลอกนักศึกษา คะแนน เกรด · สิทธิ์ `course.create`

### 3.9a Excel add-in (VBA) — เชื่อมต่อด้วยรหัสอุปกรณ์ (ทำแล้ว 2026-11-19 · migration 0011)

> add-in ของ Excel (Windows และ Mac desktop) เข้าสู่ระบบแบบ device code: add-in ขอรหัส 8 ตัว → ผู้สอนกรอกในหน้าเว็บ `/excel/link` ที่ล็อกอินอยู่แล้วและเลือก **1 รายวิชา** → add-in รับ token
> token ขึ้นต้น `cmasx_` ใช้ได้ 8 ชั่วโมง เฉพาะ `course.view` และ `score.edit` ของรายวิชานั้น · route อื่นทั้งหมดตอบ 404 (`excelTokenAllows` ใน access.middleware.ts) · เก็บเฉพาะ SHA-256 · ไม่อยู่ในไฟล์ Excel
> แผน: [excel-vba-sync-plan](../planning/excel-vba-sync-plan.md)

| | Method | Path | Role | Scope | หมายเหตุ |
|---|---|---|---|---|---|
| ✅ | POST | `/excel/device` | ไม่ต้องล็อกอิน | — | ขอ deviceCode + userCode · อายุ 10 นาที · 10 ครั้ง/15 นาทีต่อ IP |
| ✅ | POST | `/excel/token` | ไม่ต้องล็อกอิน | — | add-in ถามทุก 5 วินาที · `pending` / `expired` / `ok` + token (ครั้งเดียว) |
| ✅ | GET | `/excel/addin` | ไม่ต้องล็อกอิน | — | เวอร์ชันและ SHA-256 ของ add-in · `workbook {version, available}` ของไฟล์กรอกคะแนน · ไม่ดาวน์โหลดโค้ดอัตโนมัติ |
| ✅ | GET | `/excel/addin/file` | ล็อกอินแล้ว (เว็บเท่านั้น) | — | ไฟล์ `CMAS.xlam` · 404 จนกว่าจะมี SHA-256 และไฟล์ตรงกับค่านั้น |
| ✅ | POST | `/courses/:courseId/excel-links` | ผู้สอนของวิชา | ✅ `score.edit` | body `{userCode}` · `webSessionOnly`: token ของ add-in ใช้ไม่ได้แม้เป็นวิชาเดียวกัน (token หนึ่งออก token ถัดไปไม่ได้) |
| ✅ | GET | `/courses/:courseId/excel-workbook` | ผู้สอนของวิชา | ✅ `score.edit` | ไฟล์กรอกคะแนน `.xlsm` ของวิชานี้ (VBA ชุดเดียวกับ add-in) มีรายชื่อทุกคนและคะแนนล่าสุดในไฟล์แล้ว (`workbook-fill.ts`) ประทับ custom properties: ที่อยู่ API (จาก Host ของคำขอ), courseId, ชื่อวิชา และตั๋วเชื่อมต่อ (deviceCode ที่อนุมัติแล้ว ใช้ครั้งเดียว 10 นาที) · `webSessionOnly` · 10 ครั้ง/15 นาที · `Cache-Control: no-store` · 404 จนกว่า template จะมี SHA-256 และตรงกัน |
| ✅ | GET | `/courses/:courseId/revision` | ผู้สอนของวิชา · token ของ add-in | ✅ `course.view` | `{revision}` · add-in ถามทุก 3 วินาทีขณะใช้งาน ทุก 10 วินาทีเมื่อว่าง · คำขอจาก Excel นับ rate limit แยกถัง (`RATE_LIMIT_EXCEL_MAX`) · ขยับหลังการเขียนที่สำเร็จทุกครั้ง (migration 0012) |
| ✅ | GET | `/excel/links` | any | — (เฉพาะของตัวเอง) | การเชื่อมต่อที่ยังใช้ได้ |
| ✅ | DELETE | `/excel/links/:linkId` | any | — (เฉพาะของตัวเอง) | ตัดการเชื่อมต่อทันที · ของคนอื่น → 404 |

**ยังต้องตัดสิน:** UC 9.1 เขียนว่าผู้ใช้ "แก้ไขชื่อและอีเมลของตนเอง" แต่ `PATCH /auth/me` แก้ได้แค่ชื่อ (อีเมลเป็นตัวระบุตัวตน ทั้ง Google และลิงก์อีเมลอ้างอิงอีเมลนี้) · ค่าที่ใช้ไปก่อน: **แก้ได้แค่ชื่อ** แล้วปรับไดอะแกรมให้ตรง

### 3.10 Use case → Endpoint (49 ข้อ)

> ตัวเลข = หมายเลขใน [index-q-usecase.drawio](../../../diagrams/usecase/index-q-usecase.drawio) · 📝 = ออกแบบไว้ใน §3.9 และ implement แล้ว 2026-11-19 · ทุก use case มี endpoint ที่ implement แล้ว

| UC | Function | Endpoint |
|---|---|---|
| 1.1 | เพิ่มบัญชีผู้ใช้ | 📝 `POST /users` |
| 1.2 | แก้ไขบัญชีผู้ใช้ | `GET /users` · `GET /users/:userId` · `PATCH /users/:userId` |
| 1.3 | ระงับการใช้งานบัญชี | `PATCH /users/:userId/status` |
| 1.4 | กำหนดบทบาทและสิทธิ์ | `PATCH /users/:userId` (`role`) · 📝 `POST /users` |
| 1.5 | ตรวจสอบประวัติการใช้งาน | `GET /users/:userId/auth-events` |
| 1.6 | อนุมัติบัญชีที่รออนุมัติ | `GET /users?status=PENDING` · `PATCH /users/:id/approve` |
| 2.1 | สร้างรายวิชา | `POST /courses` · `GET /users/instructors` |
| 2.2 | แก้ไขข้อมูลรายวิชา | `GET /courses/:courseId` · `PATCH /courses/:courseId` |
| 2.3 | ลบรายวิชา | `GET /courses/:courseId/impact` · `DELETE /courses/:courseId` |
| 2.4 | มอบหมายผู้สอนประจำรายวิชา | `GET /users/instructors` · `POST /courses/:courseId/instructors` |
| 2.5 | กำหนด Sec / ภาคการศึกษา | `PATCH /courses/:courseId` · `POST /courses/:courseId/duplicate` |
| 2.6 | เพิ่มผู้สอนในรายวิชา | `GET /courses/:courseId/instructors` · `POST /courses/:courseId/instructors` |
| 2.8 | ถอดผู้สอนออกจากรายวิชา | `DELETE /courses/:courseId/instructors/:userId` |
| 2.9 | ยกโครงทั้งชั้นปีไปปีใหม่ | 📝 `POST /courses/copy-level/preview` · 📝 `POST /courses/copy-level/commit` |
| 3.1 | เพิ่ม CLO | `POST /courses/:courseId/clos` |
| 3.2 | แก้ไข CLO | `PATCH /clos/:cloId` · `PATCH /courses/:courseId/clos/reorder` |
| 3.3 | กำหนดเกณฑ์ผ่านของ CLO | `PATCH /courses/:courseId` (`cloPassMark`) |
| 3.5 | ลบ CLO | `DELETE /clos/:cloId` |
| 4.1 | เพิ่มวัตถุประสงค์เชิงพฤติกรรม | `GET` · `POST /clos/:cloId/objectives` |
| 4.2 | เพิ่มวิธีการประเมิน | `POST /courses/:courseId/activities` · `PATCH /activities/:activityId` |
| 4.3 | เพิ่มเกณฑ์การประเมิน | `GET` · `PUT /courses/:courseId/criteria` |
| 4.4 | จับคู่วัตถุประสงค์กับ CLO | `POST /clos/:cloId/objectives` · `PUT /courses/:courseId/criteria` |
| 4.5 | แก้ไขวัตถุประสงค์ | `PATCH /objectives/:objectiveId` |
| 4.6 | ลบวัตถุประสงค์ | `DELETE /objectives/:objectiveId` |
| 5.1 | วิเคราะห์และสรุปข้อมูล CLO | `GET /dashboard/overview` · `GET /courses/:courseId/dashboard/summary` · `…/attainment` |
| 5.2 | คำนวณคะแนนตาม CLO | ใช้ร่วมกับ 5.1 (`lib/attainment.ts` ที่เดียว · FR-88) |
| 5.3 | แสดงผลสรุประดับรายวิชา | `GET /courses/:courseId/dashboard/summary` |
| 5.4 | ติดตามผู้เรียนรายบุคคล | `GET …/dashboard/students` · `GET …/dashboard/students/:studentId` |
| 5.5 | ส่งออกรายงาน | `GET /courses/:courseId/dashboard/export` |
| 5.6 | ระบุนักศึกษาที่ต้องติดตาม | `GET /courses/:courseId/dashboard/at-risk` |
| 5.7 | บันทึกแผนพัฒนาผู้เรียนรายคน | `PUT` · `DELETE /students/:studentId/remediation-plans/:cloId` |
| 6.1 | นำเข้าคะแนนกิจกรรม | `POST …/scores/import/preview` · `POST …/scores/import/commit` |
| 6.2 | ดาวน์โหลดเทมเพลตคะแนน | `GET /courses/:courseId/scores/template` |
| 6.3 | ตรวจสอบความถูกต้องของข้อมูล | `POST …/scores/import/preview` |
| 6.4 | ส่งออกคะแนนกิจกรรม | `GET /courses/:courseId/scores/export` |
| 6.5 | แสดงรายงานข้อผิดพลาดการนำเข้า | `GET /courses/:courseId/uploads` · `GET /uploads/:uploadId/errors` |
| 6.6 | แก้ไขคะแนนบนหน้าเว็บ | `GET` · `PUT /courses/:courseId/scores` · `POST /activities/:id/close` · `…/reopen` · `GET …/score-changes` |
| 7.1 | นำเข้ารายชื่อนักศึกษา | `POST /courses/:courseId/students` · `POST …/students/import/preview` · `…/commit` |
| 7.2 | ดาวน์โหลดเทมเพลตรายชื่อ | `GET /courses/:courseId/students/template` |
| 7.3 | ตรวจสอบรูปแบบและรายการซ้ำ | `POST …/students/import/preview` |
| 7.4 | ส่งออกรายชื่อนักศึกษา | 📝 `GET /courses/:courseId/students/export` |
| 7.5 | แสดงรายงานข้อผิดพลาดการนำเข้า | `GET /courses/:courseId/uploads` · `GET /uploads/:uploadId/errors` |
| 7.6 | ลบนักศึกษาออกจากรายวิชา | `DELETE /students/:studentId` · `POST …/withdraw` · `POST …/restore` |
| 8.1 | กำหนดขอบเขตเกรด | `PUT /courses/:courseId/grade-bands` |
| 8.2 | ประมวลผลและตรึงเกรด | `GET /courses/:courseId/grading` · `POST …/grading/run` · `DELETE …/grading` · `GET …/grades/export` |
| 8.3 | ปรับเกรดรายบุคคล | `PUT` · `DELETE /students/:studentId/grade-override` |
| 9.1 | แก้ไขชื่อของตนเอง | `GET /auth/me` · `PATCH /auth/me` (ชื่ออย่างเดียว ดูข้อที่ต้องตัดสินใน §3.9) |
| 9.2 | ลงทะเบียนด้วยลิงก์อีเมล | `POST /auth/email-link` · `POST /auth/email-link/verify` |
| 9.3 | ลงทะเบียนด้วยบัญชี Google | `POST /auth/google` |

ใช้ร่วมทุกบทบาท: `POST /auth/refresh` · `POST /auth/logout` · `GET /courses` · `GET /events` (อัปเดตสด) · `GET /health`

---

## 4. Auth & Users

### 4.1 `POST /auth/email-link` — FR-01, FR-07

```jsonc
// Request
{ "email": "somchai@kmutnb.ac.th" }

// 200 — ข้อความเดียวกันไม่ว่าอีเมลนี้มีบัญชีหรือไม่
{ "success": true, "data": { "message": "ถ้าอีเมลนี้ลงทะเบียนได้ ระบบส่งลิงก์เข้าสู่ระบบไปแล้ว" } }
```

| กรณี | ผลลัพธ์ |
|---|---|
| อีเมลรูปแบบผิด | `400` |
| อีเมลโดเมนอื่น / ยังไม่มีบัญชี / ถูกระงับ | `200` ข้อความเดียวกัน — ยังไม่สร้างบัญชี ตัดสินสถานะตอนเปิดลิงก์ (FR-08) |
| ขอซ้ำภายใน 60 วินาที | `200` ข้อความเดียวกัน แต่ไม่ส่งอีเมลฉบับที่สอง (FR-07) — ไม่ใช่ `429` เพราะคำตอบต่างกันจะบอกได้ว่ามีคนเพิ่งขอให้อีเมลนี้ |
| เกินเพดานต่อ IP (30 ครั้ง / 15 นาที) | `429` (`@fastify/rate-limit` เฉพาะ route นี้) |
| production ยังไม่ตั้ง `SMTP_URL` | `503` เหมือนกันทุกอีเมล |

โทเคน 32 bytes (base64url 43 ตัว) เก็บเฉพาะ SHA-256 ใน `EmailVerificationToken` (ผูกกับอีเมล · `userId` เมื่อมีบัญชีแล้ว · migration `0010`) ·
ใช้ครั้งเดียว อายุ 24 ชม. · ลิงก์ใหม่ยกเลิกลิงก์เก่าของอีเมลเดียวกัน · ลิงก์คือ `<CORS_ORIGIN>/auth/link#<token>` โทเคนอยู่หลัง `#` จึงไม่เข้า log ของ server ·
ส่งอีเมลหลังตอบ client (ไม่ await) เพื่อไม่ให้เวลาตอบบอกว่าอีเมลมีบัญชีหรือไม่ · ไม่ตั้ง `SMTP_URL` ใน development: พิมพ์ลิงก์ลง log ของ server แทน ·
ผังตัดสินใจ: [CMAS-Flowchart-AuthMethods.drawio](../../../diagrams/flowchart/CMAS-Flowchart-AuthMethods.drawio)

### 4.2 `POST /auth/refresh`

```jsonc
{ "refreshToken": "eyJ..." }   // → 200 { accessToken, user }
```
`user` มีรูปเดียวกับ `GET /auth/me` อ่านจากแถวจริงตอนนั้น หน้าเว็บที่โหลดใหม่จึงเริ่ม session ได้ในคำขอเดียว ไม่ต้องเรียก `/auth/me` ต่อ (NFR-01)
`401` เมื่อ token หมดอายุ/ปลอม/บัญชีถูกปิดไปแล้ว (ตรวจ `isActive` ใหม่ทุกครั้ง — NFR-19)

### 4.3 `POST /auth/logout`

v1 ใช้ stateless JWT จึงไม่มี token blacklist — endpoint นี้แค่ตอบ `200` ให้ client
ทิ้ง token ใน store ของตัวเอง **ต้องเขียนไว้ในเล่มให้ตรงความจริง ห้ามอ้างว่า revoke ได้**

### 4.4 `GET /auth/me`

คืน user จาก**แถว `User` สด ๆ** ไม่ใช่จาก claim ใน token (NFR-19) — client ใช้ค่านี้
ตัดสินใจแสดงเมนู แต่การซ่อนเมนูไม่ใช่การควบคุมสิทธิ์ (NFR-06)

### 4.5 `POST /auth/email-link/verify` — FR-01, FR-07, FR-08

```jsonc
{ "token": "..." }   // 200 | 400 | 401 | 403
// 200 ACTIVE  → { status: "ACTIVE", user: {...}, accessToken } + refresh cookie
// 200 PENDING → { status: "PENDING", email, message }   ← รูปแบบเดียวกับ POST /auth/google (+ email)
```
`400` โทเคนไม่ใช่ 43 ตัว base64url · `401` โทเคนไม่มี / ใช้แล้ว / หมดอายุ / ถูกแทนด้วยลิงก์ใหม่ (ข้อความเดียวกันทุกกรณี) ·
`403` บัญชีถูกปิด — บอกได้เพราะการเปิดลิงก์คือการพิสูจน์ว่าเป็นเจ้าของอีเมล (SRS FR-03) ·
ตัดสินสถานะตามกฎเดียวกับ `/auth/google`: โดเมนคณะ (ตรงตัว) → `ACTIVE` · โดเมนอื่น → `PENDING` · `ADMIN_EMAILS` → `ADMIN` ·
ไม่มีบัญชี → สร้างเป็น `INSTRUCTOR` ชื่อ = ส่วนหน้า @ (แก้ได้ที่ `PATCH /auth/me`) · จับคู่บัญชีเดิมด้วยอีเมลแบบไม่สนตัวพิมพ์ ·
บันทึก AuthEvent `REGISTER` (บัญชีใหม่) และ `LOGIN` · หน้าที่รับลิงก์ฝั่ง client คือ `/auth/link`

### 4.6 `GET /users` — FR-05

Query: `q` (ชื่อ/อีเมล) · `role` (`ADMIN|INSTRUCTOR`) · `isActive` (`true|false`) · `page` · `perPage`

```jsonc
{
  "success": true,
  "data": [{ "id": "clx1", "email": "...", "name": "...", "role": "INSTRUCTOR", "isActive": true, "courseCount": 3 }],
  "meta": { "total": 24, "page": 1, "perPage": 20 }
}
```

### 4.7 `POST /users` — FR-05

```jsonc
{ "email": "new@kmutnb.ac.th", "name": "สมหญิง", "role": "INSTRUCTOR" }  // → 201 · ไม่มีรหัสผ่าน ผู้ใช้เข้าด้วย Google หรือลิงก์อีเมล
```
`409` เมื่ออีเมลซ้ำ · `googleSub` และโทเคนลิงก์**ห้ามปรากฏใน response ใด ๆ**

### 4.8 `PATCH /users/:userId/status` — FR-03, FR-06

```jsonc
{ "isActive": false }   // → 200
```

> **ไม่มี `DELETE /users/:userId` โดยเจตนา** — FR-06 ห้ามลบ User ที่ยังผูกกับรายวิชา
> หรือเคยอัปโหลดคะแนน และ `onDelete: Restrict` ทั้งสองความสัมพันธ์บังคับไว้ที่ DB อยู่แล้ว
> การมี endpoint ที่ล้มเหลว 100% สำหรับผู้ใช้จริงทุกคนมีค่าเท่ากับกับดัก — ปิดบัญชีแทน

---

## 5. Course & Instructor Assignment

### 5.1 `GET /courses` — FR-24, FR-25

Query: `year` · `semester` · `q` (รหัสหรือชื่อ) · `page` · `perPage` · `sort` (default `code:asc`)

**ADMIN เห็นทุกวิชา · INSTRUCTOR เห็นเฉพาะวิชาที่ตนถูกมอบหมาย** — กรองด้วย
`where: { instructors: { some: { userId } } }` ที่ service ไม่ใช่กรองทีหลังที่ client (NFR-06)

```jsonc
{
  "success": true,
  "data": [{
    "id": "clx1", "code": "90641001", "name": "การเขียนโปรแกรมคอมพิวเตอร์", "nameEn": "Computer Programming",
    "semester": 1, "year": 2568, "section": "01",
    "credits": "3.0", "lectureHours": "2.0", "practiceHours": "2.0", "selfStudyHours": "5.0",
    "gradeScale": "LETTER", "gradeMethod": "CRITERION_REFERENCED",
    "passCriteria": 60, "cloPassMark": 60, "classTarget": 100,
    "counts": { "clos": 5, "activities": 8, "students": 42 },
    "instructors": [{ "userId": "clu1", "name": "สมชาย ใจดี" }]
  }],
  "meta": { "total": 12, "page": 1, "perPage": 20 }
}
```

> `counts` ต้องมาจาก `_count` ของ Prisma ใน query เดียว ไม่ใช่ loop นับทีละวิชา (NFR-02: ห้าม N+1)

### 5.2 `POST /courses` — FR-20, FR-21, FR-27, FR-28

```jsonc
{
  "code": "90641001", "name": "การเขียนโปรแกรมคอมพิวเตอร์", "nameEn": "Computer Programming",
  "semester": 1, "year": 2568, "section": "01",
  "credits": 3, "lectureHours": 2, "practiceHours": 2, "selfStudyHours": 5,
  "gradeScale": "LETTER", "gradeMethod": "CRITERION_REFERENCED",
  "passCriteria": 60, "cloPassMark": 60, "classTarget": 100,
  "instructors": [{ "userId": "clu1" }]
}
```

**Zod rules**

| Field | Rule | ที่มา |
|---|---|---|
| `code` | string 1–20 | FR-20 |
| `semester` | int 1–3 | schema comment (DB CHECK กว้างกว่าที่ 1–6) |
| `year` | int 2500–2600 — **พ.ศ.** | ASM-05 |
| `section` | string default `"01"` | FR-20 |
| `credits` | number **0–30** (0 ต้องผ่าน) | FR-27 |
| `*Hours` | number ≥ 0 | FR-27 |
| `passCriteria` / `cloPassMark` / `classTarget` | number 0–100 (default 60 / 60 / **100**) | DC-02, DC-15 |
| `instructors` | array ≥ 1 ไม่มี `role` (ผู้สอนสิทธิ์เท่ากัน — D1) | FR-23 |

| กรณี | ผลลัพธ์ |
|---|---|
| `(code, semester, year, section)` ซ้ำ | `409` — `"รหัสวิชานี้มีอยู่แล้วในภาคเรียนนี้"` (FR-21) |
| `instructors` ว่าง | `422` — `"รายวิชาต้องมีผู้สอนอย่างน้อย 1 คน"` (FR-23) |

การสร้าง Course + CourseInstructor ต้องอยู่ใน **transaction เดียว** (NFR-11) — ไม่งั้นจะเกิด
วิชาที่ไม่มีอาจารย์ ซึ่ง FR-23 ห้าม แต่ DB บังคับแทนไม่ได้ (แถว course ต้องเกิดก่อน)

### 5.3 `GET /courses/:courseId/impact` — FR-26

ให้ confirm dialog มีตัวเลขจริงก่อนลบ

```jsonc
{ "success": true, "data": { "clos": 5, "objectives": 14, "activities": 8, "criteria": 21, "students": 42, "scores": 336, "uploadLogs": 3 } }
```

### 5.4 `DELETE /courses/:courseId` — FR-26

ต้องส่ง `?confirm=true` ไม่งั้น `422` พร้อม payload เดียวกับ §5.3 — กัน client ที่ลืมทำ dialog
ลบแล้ว cascade ทั้งชุด (ยกเว้น `User` ที่เป็น Restrict)

### 5.5 `POST /courses/:courseId/instructors` — FR-22, FR-23

```jsonc
{ "userId": "clu2" }   // → 201 · ไม่มี role — ผู้สอนทุกคนสิทธิ์เท่ากัน (D1)
```

| กรณี | ผลลัพธ์ |
|---|---|
| ผู้ใช้คนนี้อยู่ในวิชาแล้ว | `409` (unique `[courseId, userId]`) |
| ผู้ใช้ `isActive = false` หรือ `status = PENDING` | `422` — `"บัญชีนี้ยังใช้งานไม่ได้"` |

### 5.6 `DELETE /courses/:courseId/instructors/:userId` — FR-23

`422` เมื่อจะเหลือ 0 คน — `"รายวิชาต้องมีผู้สอนอย่างน้อย 1 คน"` (ไม่มี PATCH เปลี่ยนบทบาทแล้ว)

---

## 6. CLO & Behavioral Objectives

### 6.1 `GET /courses/:courseId/clos` — FR-30, FR-32

```jsonc
{
  "success": true,
  "data": [{
    "id": "clc1", "number": 1, "description": "อธิบายหลักการเขียนโปรแกรมเชิงวัตถุได้",
    "weight": 25,                    // ที่ผู้สอนกรอก (E2) · null จนกว่าจะกรอก
    "computedWeight": 27.5,          // CR-02 — READ-ONLY เสมอ ใช้เทียบกับ weight
    "bloomLevel": "APPLY", "soloLevel": "DEEP", "levelSource": "AUTO",
    "classTarget": null,             // null = ใช้ Course.classTarget
    "objectiveCount": 3,
    "isMeasured": true               // FR-48 — false = ไม่มีกิจกรรมใดวัดจุดประสงค์ของ CLO นี้
  }],
  "meta": { "weightSum": 95, "weightWarnings": [{ "cloId": "clc1", "entered": 25, "computed": 27.5 }] }
}
```

> **`computedWeight` เป็นค่าอนุพัทธ์ตาม CR-02 และไม่มีทางเขียนกลับได้** — `PATCH` ที่ส่ง `computedWeight` มาต้องตอบ `400`
> ไม่ใช่เพิกเฉยเงียบ ๆ · ส่วน `weight` **เขียนได้** (E2, FR-32) — ผลรวม ≠ 100 หรือต่างจาก `computedWeight` ≥ 0.5 จุด → `200` พร้อม
> `meta.weightWarnings` **ไม่ใช่ `4xx`** (เตือน ไม่บล็อก)
> *(v1.0.0 เขียนว่ารับ `weight` แล้วต้องตอบ `400` — ยกเลิกหลังมติ E2 2026-09-17)*

### 6.2 `POST /courses/:courseId/clos` — FR-30, FR-31

```jsonc
{ "number": 3, "description": "...", "weight": 25,
  "bloomLevel": "ANALYZE", "soloLevel": "DEEP", "levelSource": "AUTO", "classTarget": null }   // → 201
```
`409` เมื่อ `number` ซ้ำในวิชา · `weight` 0–100 หรือ null (DC-15) · **ไม่มี `threshold`** — เกณฑ์ผ่าน CLO อยู่ที่ `Course.cloPassMark` (`PATCH /courses/:courseId`) ·
`levelSource = AUTO` → server คำนวณ `soloLevel` จากตาราง Bloom→SOLO เอง (REMEMBER/UNDERSTAND→SURFACE · APPLY/ANALYZE→DEEP · EVALUATE/CREATE→TRANSFER) ·
`MANUAL` → รับทั้งสองระดับตามที่ส่ง

### 6.3 `PATCH /courses/:courseId/clos/reorder` — FR-31

```jsonc
{ "order": ["clc3", "clc1", "clc2"] }   // → 200, number = index + 1
```

**ต้องอยู่ใน transaction เดียว** และเขียนแบบสองเฟส (ตั้งค่าลบชั่วคราว → ตั้งค่าจริง)
เพราะ `@@unique([courseId, number])` จะชนกลางทางถ้าอัปเดตทีละแถวตรง ๆ
`400` เมื่อ array ไม่ครบทุก CLO ของวิชาหรือมี id แปลกปลอม

### 6.4 `DELETE /clos/:cloId` — FR-36

ถ้ามี `AssessmentCriteria` ผูกอยู่กับจุดประสงค์ของ CLO นี้ → ต้องส่ง `?confirm=true` ไม่งั้น `422` พร้อม

```jsonc
{ "success": false, "message": "การลบ CLO นี้จะทำให้ผลการประเมินที่คำนวณไว้เปลี่ยน",
  "errors": { "criteria": 4, "activities": 3 } }
```

### 6.5 Behavioral Objectives — FR-33

```
GET    /clos/:cloId/objectives          → [{ id, number, description, weight, activityCount }]
POST   /clos/:cloId/objectives          { number, description, weight? }   → 201 | 409 (number ซ้ำต่อ CLO)
PATCH  /objectives/:objectiveId         { number?, description?, weight? } → 200
DELETE /objectives/:objectiveId                                            → 200 (cascade AssessmentCriteria)
```

`weight` = สัดส่วนของจุดประสงค์ต่อ CLO นี้ · รวมต่อ CLO ควร = 100 ไม่ครบ → `meta.warnings` และ **ล็อกผลการประเมินของ CLO นั้น** (FR-34, CR-01) · null ได้ระหว่างกรอก

---

## 7. Activity & Assessment Criteria

### 7.1 `GET /courses/:courseId/activities` — FR-40, FR-43

```jsonc
{
  "success": true,
  "data": [{ "id": "cla1", "name": "สอบกลางภาค", "type": "TEST", "assessmentMethod": "EXAM", "criteriaNote": "",
             "passMark": 50, "maxScore": 100, "order": 1, "weight": 30,
             "scoredCount": 38, "studentCount": 42 }],     // FR-64
  "meta": { "totalWeight": 95, "isWeightComplete": false } // FR-43 — < 100 เตือน ไม่บล็อก · > 100 ปฏิเสธ 422
}
```

> `meta.totalWeight` เป็น**คำเตือน ไม่ใช่การบล็อก** — ระหว่างกรอกยังไม่ครบ 100 เป็นเรื่องปกติ
> จุดที่บล็อกจริงคือ Dashboard (FR-45, FR-84) ไม่ใช่ตอนบันทึกกิจกรรม

### 7.2 `POST /courses/:courseId/activities` — FR-40, FR-41

```jsonc
{ "name": "สอบกลางภาค", "type": "TEST", "assessmentMethod": "EXAM", "criteriaNote": "ข้อสอบปรนัย 40 ข้อ",
  "passMark": 50, "maxScore": 100, "weight": 30, "order": 1 }  // → 201
```
`maxScore` **> 0 เคร่งครัด** (FR-41, DC-03 — ทุกสูตรใน §3 หารด้วยค่านี้) · `weight` 0–100 · `passMark` 0–100 (% ของ `maxScore` — รายงานอย่างเดียว ไม่ใช่เกณฑ์ผ่าน CLO) · `type` ∈ LECTURE / LAB / TEST / PROJECT · `assessmentMethod` ∈ QUIZ / EXAM / RUBRIC / WORK / OBSERVATION

### 7.3 `PATCH /activities/:activityId` — FR-40, FR-41

การลด `maxScore` ให้ต่ำกว่าคะแนนที่มีอยู่แล้ว → `422` พร้อมจำนวนแถวที่จะขัดกับ trigger

```jsonc
{ "success": false, "message": "มีคะแนนที่บันทึกไว้แล้ว 7 รายการสูงกว่าคะแนนเต็มใหม่",
  "errors": { "conflictingScores": 7, "maxExistingScore": 88 } }
```

> จุดนี้คือ NFR-12 ตรง ๆ: DB trigger บังคับ `score <= maxScore` อยู่แล้ว แต่ถ้าปล่อยให้
> trigger เป็นด่านแรก ผู้ใช้จะได้ `500` พร้อมข้อความ Postgres ภาษาอังกฤษ — API ต้องดักก่อน

### 7.4 `GET /courses/:courseId/criteria` — FR-44, FR-45, FR-48

เมทริกซ์ Activity × **จุดประสงค์** เต็มใบในหนึ่ง request (หน้าเชื่อมกิจกรรมกับจุดประสงค์แสดงทั้งตาราง)

```jsonc
{
  "success": true,
  "data": {
    "objectives": [{ "id": "clo1", "cloId": "clc1", "number": 1, "label": "1.1", "weight": 40 },
                   { "id": "clo2", "cloId": "clc1", "number": 2, "label": "1.2", "weight": 60 }],
    "activities": [{ "id": "cla1", "name": "สอบกลางภาค", "weight": 30 }],
    "cells": [{ "activityId": "cla1", "objectiveId": "clo1", "weight": 60 },
              { "activityId": "cla1", "objectiveId": "clo2", "weight": 40 }]
  },
  "meta": {
    "activityWeightSums": { "cla1": 100 },      // FR-45 — ต้อง = 100 ต่อกิจกรรม
    "unlinkedActivityIds": [],                  // กิจกรรมที่ไม่ผูกจุดประสงค์เลย → ล็อก (FR-34)
    "unmeasuredObjectiveIds": ["clo5"],         // FR-48
    "objectiveWeightSums": { "clc1": 100 },     // CR-01 — ต้อง = 100 ต่อ CLO
    "isReadyForDashboard": false                // FR-84
  }
}
```

### 7.5 `PUT /courses/:courseId/criteria` — FR-34, FR-44, FR-45, FR-46

**แทนที่เมทริกซ์ทั้งใบในหนึ่ง transaction** (ไม่ใช่ POST/DELETE ทีละช่อง) — หน้าจอนี้ผู้ใช้แก้
หลายช่องแล้วกดบันทึกครั้งเดียว การยิงทีละช่องจะทิ้งสถานะครึ่ง ๆ กลาง ๆ ไว้เมื่อ request ที่ 3 ล้ม

```jsonc
{ "cells": [{ "activityId": "cla1", "objectiveId": "clo1", "weight": 60 },
            { "activityId": "cla1", "objectiveId": "clo2", "weight": 40 }] }
```

| กรณี | ผลลัพธ์ |
|---|---|
| `activityId` หรือ `objectiveId` ไม่ได้อยู่ในวิชานี้ (จุดประสงค์นับตาม CLO ของมัน) | `422` — **ต้องตรวจที่ API ก่อน** ถึงจะมี DB trigger `trg_criteria_same_course` รออยู่ (FR-46, DC-04) |
| น้ำหนักรวมต่อกิจกรรม ≠ 100 | `200` + `meta.warnings` (FR-45 = เตือนตอนบันทึก, บล็อกที่ Dashboard) |
| `weight` ≤ 0 หรือ > 100 | `400` (CHECK `chk_criteria_weight` : > 0 และ ≤ 100) |

ช่องที่หายไปจาก `cells` = ลบแถว `AssessmentCriteria` นั้น

> **ไม่มี `PUT /criteria/:criteriaId/objectives` และไม่มีข้อกำหนด FR-35 แล้ว (0006)** — การผูกจุดประสงค์ **เป็นเส้นทางคำนวณหลัก** ของ CR-03
> ไม่ใช่ข้อมูลเสริมที่ต้องไม่กระทบคะแนน · test ที่ควรมีแทนคือ: เปลี่ยน `AssessmentCriteria.weight` แล้ว `objScore` / `cloScore` เปลี่ยนตามสูตร CR-03 ทุกตัว

---

## 8. Student Roster

### 8.1 `GET /courses/:courseId/students` — FR-50

Query: `q` (รหัสหรือชื่อ) · `page` · `perPage` · `sort` (default `studentCode:asc`)

```jsonc
{ "success": true,
  "data": [{ "id": "cls1", "studentCode": "6703001", "name": "สมศักดิ์ เรียนดี", "scoredCount": 6, "activityCount": 8 }],
  "meta": { "total": 42, "page": 1, "perPage": 20 } }
```

> **ห้ามมี field อีเมล / ชั้นปี / สาขา / คณะ** — ไม่มีใน `Student` และ OI-05 ตัดออกจาก v1 แล้ว
> (FR-54) ถ้า UI ต้องการ ต้องแก้ schema ก่อน ไม่ใช่ให้ API แต่งค่าขึ้นมา

### 8.2 `POST /courses/:courseId/students` — FR-50, FR-51

```jsonc
{ "studentCode": "6703001", "name": "สมศักดิ์ เรียนดี" }   // → 201
```
`409` เมื่อ `studentCode` ซ้ำ**ในวิชานี้** — ซ้ำข้ามวิชาถูกต้องและต้องผ่าน (ASM-01, FR-51)

### 8.3 `DELETE /students/:studentId` — FR-53

ต้อง `?confirm=true` เมื่อมีคะแนนอยู่ ไม่งั้น `422` + `{ "scores": 6 }`

### 8.4 Import รายชื่อ — FR-52

```
GET  /courses/:courseId/students/template          → 200 (xlsx: รหัสนักศึกษา | ชื่อ-นามสกุล)
POST /courses/:courseId/students/import/preview    multipart/form-data: file
POST /courses/:courseId/students/import/commit     { "previewToken": "..." }
```

ใช้ pattern preview → commit เดียวกับคะแนน (§9.4) เพราะเป็นความคาดหวังเดียวกันของผู้ใช้
และใช้โค้ด validate ชุดเดียวกันได้

---

## 9. Score Entry, Import/Export & Upload Log

### 9.1 `GET /courses/:courseId/scores` — FR-60, FR-62, FR-64

ตารางกรอกคะแนน: **แถว = นักศึกษา · คอลัมน์ = Activity** (ไม่ใช่ CLO — OI-01)

```jsonc
{
  "success": true,
  "data": {
    "course": { "code": "90641001", "name": "…", "nameEn": null, "section": "01", "semester": 2, "year": 2569,
                "credits": "3 (2-2-5)", "instructors": ["…"] },   // หัวฟอร์มคะแนนใน Excel · มาจากแถว Course ล้วน ไม่มีชื่อสถาบัน
    "activities": [{ "id": "cla1", "name": "สอบกลางภาค", "maxScore": 100, "order": 1 }],
    "students": [{
      "id": "cls1", "studentCode": "6703001", "name": "สมศักดิ์ เรียนดี",
      "scores": { "cla1": 78, "cla2": null }     // null = ยังไม่ประเมิน (FR-62)
    }]
  },
  "meta": { "progress": { "cla1": { "scored": 38, "total": 42 } } }   // FR-64
}
```

> **`"cla2": null` กับการไม่มี key `cla2` ต้องหมายถึงสิ่งเดียวกัน = ยังไม่ประเมิน**
> และห้ามเป็น `0` เด็ดขาด — `0` คือคะแนนที่นักศึกษาได้จริง การปนกันสองอย่างนี้
> ทำให้ CR-03 คำนวณผิดทั้งวิชาโดยไม่มีอะไรฟ้อง (FR-62)

### 9.2 `PUT /courses/:courseId/scores` — FR-61, FR-62, FR-63

```jsonc
{
  "scores": [
    { "studentId": "cls1", "activityId": "cla1", "score": 78 },
    { "studentId": "cls2", "activityId": "cla1", "score": null }   // null = ลบแถว = กลับไป "ยังไม่ประเมิน"
  ]
}
```

- **upsert ทั้งชุดใน transaction เดียว** — สำเร็จทั้งหมดหรือไม่สำเร็จเลย (FR-63, NFR-11)
- ตอบ `200 { written, unchanged, revision }` · `revision` คือเลข `Course.revision` หลังการเขียนนี้ (ขยับใน service ไม่ใช่ใน hook หลังตอบ) · add-in Excel เห็นว่าเท่ากับเลขที่ตัวเองโหลดไว้ +1 แปลว่าไม่มีใครเขียนแทรก จึงไม่ต้องโหลดตารางซ้ำ · `null` ถ้าขยับไม่สำเร็จ (คะแนนบันทึกแล้ว hook ขยับแทน)
- `score: null` → `prisma.score.deleteMany` ไม่ใช่เขียน 0 (FR-62)
- validate `0 ≤ score ≤ maxScore` ที่ API ก่อน (FR-61, NFR-12) → `422` พร้อมรายแถวที่ผิด:

```jsonc
{ "success": false, "message": "มีคะแนนเกินคะแนนเต็มของกิจกรรม",
  "errors": { "rows": [{ "studentCode": "6703004", "activity": "สอบกลางภาค", "score": 105, "maxScore": 100 }] } }
```

> ⚠ **NFR-08 / CON-02:** endpoint นี้ห้าม log body ไม่ว่ากรณีใด — มีทั้งรหัสนักศึกษาและคะแนน
> ต้องตั้ง `logger.redact` หรือปิด body logging ที่ route นี้โดยเฉพาะ

### 9.3 `GET /courses/:courseId/scores/template` — FR-66

xlsx ที่**เติมรหัสนักศึกษาและชื่อไว้แล้ว** 1 คอลัมน์ต่อ 1 กิจกรรม
หัวคอลัมน์ `<ชื่อกิจกรรม> (เต็ม N)` ตาม SRS §5.3

### 9.4 Import คะแนน — FR-67, FR-68, FR-69, FR-71

**สองเฟส: preview → commit** (FR-67 บังคับให้ผู้ใช้เห็นก่อนเขียนจริง)

```
POST /courses/:courseId/scores/import/preview     multipart/form-data: file (≤ 10 MB, CON-03)
```

```jsonc
// 200
{
  "success": true,
  "data": {
    "previewToken": "prv_01J...",       // อายุ 15 นาที, ผูกกับ courseId + userId
    "fileName": "scores-midterm.xlsx",
    "summary": { "total": 42, "ok": 39, "failed": 3 },
    "columns": [{ "header": "สอบกลางภาค (เต็ม 100)", "activityId": "cla1", "matched": true }],
    "rows": [
      { "row": 2, "studentCode": "6703001", "status": "ok", "values": { "cla1": 78 } },
      { "row": 5, "studentCode": "6703099", "status": "error", "errorCode": "STUDENT_NOT_IN_COURSE",
        "message": "ไม่พบรหัสนักศึกษานี้ในรายวิชา" }
    ]
  }
}
```

**errorCode ที่ต้องรองรับครบทั้ง 6 ตาม FR-69** — ตัวนี้คือสิ่งที่ **H3 (≥ 95%)** วัดตรง ๆ
([[objectives-hypotheses-evaluation]] §2)

| errorCode | ความหมาย | ข้อความไทย |
|---|---|---|
| `STUDENT_NOT_IN_COURSE` | รหัสนักศึกษาไม่มีในวิชา | "ไม่พบรหัสนักศึกษานี้ในรายวิชา" |
| `SCORE_NOT_NUMERIC` | คะแนนไม่ใช่ตัวเลข | "คะแนนต้องเป็นตัวเลข" |
| `SCORE_EXCEEDS_MAX` | คะแนนเกิน `maxScore` | "คะแนนเกินคะแนนเต็มของกิจกรรม (เต็ม N)" |
| `SCORE_NEGATIVE` | คะแนนติดลบ | "คะแนนต้องไม่ติดลบ" |
| `DUPLICATE_STUDENT_IN_FILE` | รหัสซ้ำในไฟล์ | "รหัสนักศึกษานี้ปรากฏซ้ำในไฟล์ (แถวที่ N)" |
| `UNKNOWN_ACTIVITY_COLUMN` | คอลัมน์กิจกรรมไม่ตรง | "ไม่พบกิจกรรมที่ตรงกับคอลัมน์นี้ในรายวิชา" |

```
POST /courses/:courseId/scores/import/commit      { "previewToken": "prv_01J..." }
```

```jsonc
// 200
{ "success": true, "data": { "uploadLogId": "clg1", "recordsOk": 39, "recordsFail": 3 } }
// 409 — ข้อมูลเปลี่ยนหลังตรวจไฟล์ ไม่บันทึกอะไรเลย (รวม ScoreUploadLog)
{ "success": false, "message": "ข้อมูลเปลี่ยนไปหลังตรวจไฟล์ …",
  "errors": { "cells": [{ "studentId": "cls1", "activityId": "cla1", "label": "65010001 Quiz 1", "reason": "คะแนนถูกแก้หลังตรวจไฟล์" }] } }
```

- **ตรวจซ้ำตอน commit** ใน transaction เดียวกับที่เขียน: คะแนนถูกแก้ · กิจกรรมปิด · นักศึกษาถอน · เกรดถูกตรึง → `409` ทั้งไฟล์ แล้วหน้าเว็บตรวจไฟล์เดิมให้ใหม่ (preview token ใช้ได้ครั้งเดียว)
- ช่องที่ยกเว้นอยู่แล้ว นำเข้า "ยกเว้น" ซ้ำ → เหตุผลเดิมยังอยู่
- การเขียนคะแนนกับการตรึงเกรดล็อกแถว `Course` (`repositories/course-lock.ts`) จึงไม่เกิดสลับกัน
- การแก้กิจกรรมของรายวิชา (เพิ่ม แก้ ลบ ทำสำเนา เรียงลำดับ ตารางเชื่อม น้ำหนักกลุ่ม) ล็อกแถว `Course` ก่อน แล้วจึงตรวจกฎจากข้อมูลที่อ่านหลังล็อก น้ำหนักรวมจึงไม่เกิน 100% แม้สองคนบันทึกพร้อมกัน · การเขียนคะแนนล็อกแถวนักศึกษาด้วย เพราะช่องที่ยังว่างไม่มีแถว `Score` ให้ล็อก (ทดสอบใน `concurrent-writes.db.test.ts`)

- **commit เฉพาะแถวที่ผ่าน** — แถวเสียไม่ทำให้ทั้งไฟล์ล้ม (FR-68)
  นี่คือข้อยกเว้นเดียวของ A-5: แถวที่ผ่านทั้งหมดอยู่ใน transaction เดียว แถวที่ไม่ผ่านถูกข้าม
- เขียน `ScoreUploadLog` **ทุกครั้ง แม้ล้มเหลวทั้งไฟล์** (FR-71) — `recordsOk = 0` ก็ต้องมีแถว
- `previewToken` หมดอายุ / ไม่ใช่ของ course นี้ / ไม่ใช่ของผู้ใช้คนนี้ → `422`

### 9.5 `GET /courses/:courseId/scores/export` — FR-70

Query: `type=raw` (คะแนนดิบ) | `type=clo` (สรุป CLO) | `type=both` (default)
→ `200` `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`

**ต้องเรียก `attainment.service.ts` ตัวเดียวกับที่ Dashboard ใช้** (FR-88) — ห้ามคำนวณซ้ำที่นี่

### 9.6 `GET /courses/:courseId/uploads` — FR-71, FR-72

```jsonc
{ "success": true,
  "data": [{ "id": "clg1", "fileName": "scores-midterm.xlsx",
             "uploadedBy": { "id": "clu1", "name": "สมชาย ใจดี" },
             "recordsOk": 39, "recordsFail": 3,      // แยกคอลัมน์ (FR-72)
             "createdAt": "2026-08-06T03:12:00.000Z" }],
  "meta": { "total": 3, "page": 1, "perPage": 20 } }
```

### 9.7 `GET /uploads/:uploadId/errors` — FR-68, FR-72

รายการแถวที่ไม่ผ่านของการอัปโหลดครั้งนั้น — `?format=xlsx` ให้ดาวน์โหลดเป็นไฟล์ได้ (FR-68)

> ⚠ **ต้องมีที่เก็บรายละเอียดแถวที่ผิด** ซึ่ง `ScoreUploadLog` ปัจจุบันไม่มี (เก็บแค่ตัวนับ)
> ดู §12 G-5 — ถ้าไม่แก้ endpoint นี้ทำไม่ได้และ FR-72 ตกไปครึ่งข้อ

---

## 10. Dashboard & Reports

> **ทุกตัวเลขในหมวดนี้ต้องมาจาก `services/attainment.service.ts` ตัวเดียว** (FR-88, SRS §3)
> Controller ห้ามคำนวณเอง และ export (§9.5) ต้องเรียก service เดียวกัน

### 10.1 `GET /dashboard/overview` — FR-80

ADMIN เห็นทั้งคณะ · INSTRUCTOR เห็นเฉพาะวิชาของตน

```jsonc
{ "success": true, "data": {
  "courseCount": 3, "studentCount": 118,
  "cloCompleted": 8, "cloTotal": 15,
  "scoreProgress": { "scored": 640, "expected": 944 }
} }
```

### 10.2 `GET /courses/:courseId/dashboard/attainment` — FR-81, FR-82, FR-84

```jsonc
{
  "success": true,
  "data": {
    "classTarget": 100,
    "cloPassMark": 60,
    "clos": [{
      "cloId": "clc1", "number": 1, "description": "...",
      "attainment": 76.19,          // CR-04 — null ถ้าคำนวณไม่ได้
      "status": "ACHIEVED",         // ACHIEVED | NOT_ACHIEVED | INSUFFICIENT_DATA
      "passedCount": 32, "evaluableCount": 42, "notEvaluatedCount": 0
    }]
  },
  "meta": {
    "computable": false,
    "blockers": [
      { "code": "ACTIVITY_WEIGHT_INCOMPLETE", "message": "น้ำหนักกิจกรรมรวมได้ 95% (ต้องเป็น 100%)", "detail": { "totalWeight": 95 } },
      { "code": "CRITERIA_WEIGHT_INCOMPLETE", "message": "กิจกรรม \"สอบปลายภาค\" มีน้ำหนักเกณฑ์รวม 80%", "detail": { "activityId": "cla2" } },
      { "code": "CLO_NOT_MEASURED", "message": "CLO 5 ยังไม่ถูกกิจกรรมใดวัด", "detail": { "cloId": "clc5" } },
      { "code": "NO_SCORES", "message": "ยังไม่มีคะแนนในรายวิชานี้" }
    ]
  }
}
```

> **FR-84 คือหัวใจของหน้านี้: เมื่อข้อมูลไม่พอ ต้องบอกสาเหตุ ห้ามส่ง `attainment: 0`**
> `0%` แปลว่า "นักศึกษาทุกคนไม่ผ่าน" ซึ่งเป็นคนละเรื่องกับ "ยังไม่มีข้อมูลพอจะบอก"
> — และเป็นตัวเลขที่อาจารย์ใช้ตัดสินใจแทรกแซงนักศึกษาจริง ๆ

### 10.3 `GET /courses/:courseId/dashboard/at-risk` — FR-83

```jsonc
{
  "success": true,
  "data": [{
    "studentId": "cls7", "studentCode": "6703007", "name": "สมหมาย ตั้งใจ",
    "failedClos": [{ "cloId": "clc2", "number": 2, "score": 41.25, "passMark": 60 }],
    "totalScore": 52.4, "coursePassed": false
  }],
  "meta": { "atRiskCount": 6, "notEvaluatedCount": 4, "evaluatedCount": 38 }
}
```

> **OI-12 ปิดแล้ว (2026-08-23 · CR-03.1)** — นักศึกษาที่ `cloScore = null` ทุกตัว (ยังไม่มีคะแนนเลย)
> **ไม่นับเป็น at-risk** แต่ต้องโผล่ใน `meta.notEvaluatedCount` เป็นสถานะที่สาม
> ถ้าไม่ทำแบบนี้ ต้นเทอมระบบจะรายงาน at-risk ต่ำกว่าความจริง ซึ่งขัดกับ **H2**
> ([[objectives-hypotheses-evaluation]] §2 · E-04)

### 10.4 `GET /courses/:courseId/dashboard/students/:studentId` — FR-85, FR-86

```jsonc
{
  "success": true,
  "data": {
    "student": { "id": "cls7", "studentCode": "6703007", "name": "สมหมาย ตั้งใจ" },
    "gradeScale": "LETTER",
    "clos": [{ "cloId": "clc1", "number": 1, "score": 72.5, "passMark": 60, "status": "PASS",
               "objectives": [{ "objectiveId": "clo1", "score": 80.0 }, { "objectiveId": "clo2", "score": 68.3 }] },
             { "cloId": "clc3", "number": 3, "score": null, "passMark": 60, "status": "NOT_EVALUATED", "objectives": [] }],
    "activities": [{ "activityId": "cla1", "name": "สอบกลางภาค", "score": 78, "maxScore": 100, "weight": 30 }],
    "totalScore": 52.4,                 // CR-05, null ถ้ายังไม่มีคะแนนเลย
    "coursePassed": false,              // CR-05 เทียบกับ passCriteria
    "passFailResult": null              // CR-06: "S" | "U" เมื่อ gradeScale = PASS_FAIL, null เมื่อ LETTER
  }
}
```

> **CR-06 / FR-86:** เมื่อ `gradeScale = PASS_FAIL` API **ห้ามส่ง field เกรดตัวอักษรใด ๆ**
> ให้ส่ง `passFailResult` เท่านั้น — การส่งมาแล้วหวังให้ client ซ่อน คือการฝากกฎทางวิชาการ
> ไว้กับ CSS

### 10.5 `GET /courses/:courseId/dashboard/export` — FR-87

`?scope=course` (default) | `?scope=student&studentId=...` · `?format=xlsx` (default) | `pdf`
→ ไฟล์ · ใช้ service เดียวกับ §10.2–§10.4 (FR-88)

---

## 11. Traceability: FR → Endpoint

| FR | Endpoint |
|---|---|
| FR-01, FR-07 | `POST /auth/email-link` · `POST /auth/email-link/verify` · `POST /auth/refresh` |
| FR-05, FR-06 | `GET/POST /users` · `PATCH /users/:userId` · `PATCH /users/:userId/status` |
| FR-08, FR-08b | `POST /auth/google` ✅ · `POST /auth/email-link/verify` · `GET /users?status=PENDING` ✅ · `PATCH /users/:id/approve` ✅ |
| FR-20, FR-21, FR-27, FR-28 | `POST /courses` · `PATCH /courses/:courseId` |
| FR-22, FR-23 | `POST` / `DELETE /courses/:courseId/instructors` (ไม่มี PATCH — ไม่มี role) |
| FR-24, FR-25 | `GET /courses` |
| FR-26 | `GET /courses/:courseId/impact` · `DELETE /courses/:courseId?confirm=true` |
| FR-30, FR-32 | `GET/POST /courses/:courseId/clos` · `PATCH /clos/:cloId` |
| FR-31 | `PATCH /courses/:courseId/clos/reorder` |
| FR-33 | `/clos/:cloId/objectives` · `/objectives/:objectiveId` |
| FR-34 | `PUT /courses/:courseId/criteria` (เมทริกซ์ Activity × จุดประสงค์) · FR-35 ยกเลิก (0006) |
| FR-36 | `DELETE /clos/:cloId` |
| FR-40, FR-41, FR-43 | `/courses/:courseId/activities` · `PATCH /activities/:activityId` |
| FR-42 | `PATCH /courses/:courseId/activities/reorder` |
| FR-44…FR-46, FR-48 | `GET/PUT /courses/:courseId/criteria` |
| FR-47 | `PATCH /courses/:courseId` (passCriteria, cloPassMark, classTarget) + `PATCH /clos/:cloId` (classTarget override) |
| FR-50, FR-51, FR-53, FR-54 | `/courses/:courseId/students` · `/students/:studentId` |
| FR-52 | `/courses/:courseId/students/template` · `/import/preview` · `/import/commit` |
| FR-60…FR-64 | `GET/PUT /courses/:courseId/scores` |
| FR-66 | `GET /courses/:courseId/scores/template` |
| FR-67, FR-69 | `POST /courses/:courseId/scores/import/preview` |
| FR-68 | `POST /courses/:courseId/scores/import/commit` · `GET /uploads/:uploadId/errors` |
| FR-70 | `GET /courses/:courseId/scores/export` |
| FR-71, FR-72 | `GET /courses/:courseId/uploads` · `GET /uploads/:uploadId/errors` |
| FR-80 | `GET /dashboard/overview` |
| FR-81, FR-82, FR-84 | `GET /courses/:courseId/dashboard/attainment` |
| FR-83 | `GET /courses/:courseId/dashboard/at-risk` |
| FR-85, FR-86 | `GET /courses/:courseId/dashboard/students/:studentId` |
| FR-87 | `GET /courses/:courseId/dashboard/export` |
| FR-88 | ทุก endpoint ใน §10 + `GET /courses/:courseId/scores/export` เรียก `attainment.service.ts` ตัวเดียว |

**FR-65** (เตือนเมื่อออกจากหน้าโดยยังไม่บันทึก) เป็น client-side ล้วน ไม่มี endpoint

---

## 12. ช่องว่างที่ต้องแก้ในโค้ดปัจจุบัน

> ตรวจกับโค้ดจริงเมื่อ 2026-09-26 (เดิม 2026-08-06) — ต้องปิดก่อนหรือระหว่าง implement route ชุดแรก

| # | ช่องว่าง | ผลถ้าไม่แก้ | ต้องทำ |
|---|---|---|---|
| ~~**G-1**~~ | **ปิดแล้ว** — `app.ts` register ทุก route (รวม `/health`) ใต้ `/api/v1` แล้ว ([modules/index.ts](../../../../app/server/src/modules/index.ts)) | — | — |
| ~~**G-2**~~ | **ปิดแล้ว** — `API_URL` ฝั่ง client ต่อ `/api/v1` ให้เอง ([app.constants.ts](../../../../app/client/src/lib/app.constants.ts)) | — | — |
| ~~**G-3**~~ | **ปิดแล้ว** — `rbac()` ถูกแทนที่ด้วย `config.access` + `authorize()` ([access.middleware.ts](../../../../app/server/src/middlewares/access.middleware.ts)) ซึ่งตัดสินตาม capability ต่อ course ไม่ใช่ role ตรง ๆ | — | — |
| ~~**G-4**~~ | **ปิดแล้ว 2026-11-10** — ไม่มีรหัสผ่านจึงไม่ต้องเพิ่ม `User.mustChangePassword` / `pwResetAt` / `pwChangedAt` (ตัด UC 1.5 รีเซ็ตรหัสผ่าน) | — | — |
| **G-5** | `ScoreUploadLog` เก็บแค่ `recordsOk` / `recordsFail` ไม่เก็บ**รายละเอียดแถวที่ผิด** — ต้นแบบ `index-q` เสนอตาราง `UploadReject` (FR-65) แต่ยังไม่อยู่ใน Prisma | `GET /uploads/:uploadId/errors` ทำไม่ได้ → FR-68 (ดาวน์โหลดรายการแถวที่ผิด) | ตัดสินใจเรื่อง `UploadReject` แล้วเพิ่ม migration `0008` |
| ~~**G-6**~~ | **ปิดแล้ว 2026-08-23** — OI-10 sign-off · CR-03 ถ่วง `Activity.weight` (ปัจจุบันคำนวณสองชั้นระดับจุดประสงค์ ดู SRS CR-03) | — | — |
| ~~**G-7**~~ | **ปิดแล้ว 2026-08-23** — OI-12 sign-off · `cloScore = null` เป็นสถานะที่สาม (CR-03.1) | — | — |
| **G-8** | route จริงมี 4 endpoint (`/health` · `/auth/google` · `/users` · `/users/:id/approve`) จาก 68 ตัวใน §3 · ยังไม่มี `criteria` / `clos` / `activities` / `scores` / dashboard ในโค้ดจริง — ต้นแบบ `docs/index-q/index-q.html` มีครบแล้วและเป็นต้นแบบของ contract นี้ | client ต่อ API ไม่ได้นอกจากหน้า login / users | ทำ route ตามลำดับ Sprint · ปิดช่องว่างข้อนี้ทีละ module |

---

_อัปเดตเอกสารนี้ทุกครั้งที่เพิ่ม/แก้ endpoint — และเมื่อขัดกับโค้ดจริง **ให้ยึดโค้ดแล้วแก้เอกสาร**_

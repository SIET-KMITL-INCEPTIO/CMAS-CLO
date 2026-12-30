# test — ทดสอบความถูกต้องและคุณภาพของทั้งระบบ

| โฟลเดอร์                       | ตอบคำถาม                                                                       | รัน                      |
| ------------------------------ | ------------------------------------------------------------------------------ | ------------------------ |
| [`e2e/`](e2e/)                 | **ความถูกต้อง:** ระบบทำงานถูกไหม ผ่านเบราว์เซอร์และ API จริง รวม accessibility | `npm run test:e2e:local` |
| [`performance/`](performance/) | **คุณภาพ (ความเร็ว):** เร็วตาม NFR-01…03 ไหม พร้อมกราฟ                         | `npm run perf`           |

รันจากโฟลเดอร์หลักของโปรเจกต์ และเปิด Docker ก่อน ชุดวัดความเร็วต้องมี `pip install matplotlib openpyxl` ด้วย

## อยากทำอะไร

| งาน                                                 | คำสั่ง / ไฟล์                                                                   |
| --------------------------------------------------- | ------------------------------------------------------------------------------- |
| **รันทุกชุดและออกรายงาน**                           | `npm run test:report` → `reports/all-<เวลา>/index.html`                         |
| ทดสอบทุกเคสในเบราว์เซอร์                            | `npm run test:e2e:local`                                                        |
| ทดสอบชุดเดียว                                       | `npm run test:e2e:local -- acceptance`                                          |
| กรอกครบทุกฟอร์ม พร้อมบันทึก request/response        | `npm run test:e2e:local -- journey` → `reports/journey/`                        |
| **ทดสอบกับ Supabase จริง**                          | `npm run test:online` → `reports/online-<เวลา>/index.html`                      |
| **ทดสอบเว็บที่ deploy แล้ว**                        | `npm run test:online -- --url https://<เว็บ>`                                   |
| เพิ่มเคสความถูกต้อง                                 | สร้าง `e2e/tests/<เรื่อง>.spec.ts` ใช้ตัวช่วยล็อกอินใน `e2e/support/session.ts` |
| วัดความเร็ว API เทียบเกณฑ์                          | `npm run perf`                                                                  |
| **เขียนเคสวัดความเร็วเอง**                          | แก้ `performance/perf-my-tests.py` แล้วรัน `npm run perf:my`                    |
| วัดเวลาเปิดหน้าเว็บ                                 | `npm run perf:pages`                                                            |
| วัดทั้ง workflow (**ใช้ Supabase เป็นค่าเริ่มต้น**) | `npm run perf:flow` หรือ `npm run perf:flow -- --db docker`                     |

ผลวัดความเร็วอยู่ใน `reports/perf/` เปิด `report.html` · คู่มือเต็ม: [performance-test.md](../docs/markdown/dev/planning/performance-test.md)

`npm run test:report` รันราว 1 ชั่วโมง เพราะ mutation test · ข้ามได้ด้วย `-- --skip mutation` · สร้างรายงานใหม่จากผลเดิมด้วย `-- --from reports/all-<เวลา>`

`npm run test:e2e` เป็นคำสั่งของ CI: ใช้ฐานข้อมูลใน `DATABASE_URL` ตรงๆ ในเครื่องให้ใช้ `test:e2e:local`

## ทดสอบผ่านอินเทอร์เน็ต (`npm run test:online`)

รายงานแม่แบบเดียวกับ `npm run test:report` แต่หน้าแรกบอกว่า **อะไรเสีย ที่ไหน เพราะอะไร** โดยเทียบรายการเดียวกันกับผล local

| ชุด    | ทดสอบอะไร                                                            | เขียนข้อมูล                          |
| ------ | -------------------------------------------------------------------- | ------------------------------------ |
| `db`   | ต่อฐานข้อมูลได้ · migration ครบ · โครงสร้างตรงกับโค้ด                | ไม่                                  |
| `e2e`  | กรอกครบทุกฟอร์มตั้งแต่เข้าระบบจนลบรายวิชา (เคส `journey`)            | บัญชี `*.online.cmas.test` ลบเมื่อจบ |
| `perf` | ความเร็ว API · เคสที่ทีมกำหนด · เปิดหน้าเว็บ · ตลอดขั้นตอน เทียบ NFR | วิชา `PERF-*` และ `FLOW-*` ลบเมื่อจบ |

| คำสั่ง                                                | ทำอะไร                                               |
| ----------------------------------------------------- | ---------------------------------------------------- |
| `npm run test:online`                                 | โค้ดในเครื่อง ต่อกับ Supabase ครบทุกชุด              |
| `npm run test:online -- --only e2e`                   | เฉพาะบางชุด · `--skip perf` = ข้าม                   |
| `npm run test:online -- --url https://<เว็บ>`         | เว็บที่ deploy แล้ว (`db` กับ `e2e`) ตรวจ smoke ก่อน |
| `npm run test:online -- --url https://… --read-only`  | แค่ smoke ไม่เขียนข้อมูล ไม่มีรายงาน                 |
| `npm run test:online -- --clean`                      | ลบข้อมูลทดสอบที่ค้างของทุกชุด                        |
| `npm run test:online -- --from reports/online-<เวลา>` | สร้างรายงานใหม่จากผลเดิม                             |

- **ผล local ที่ใช้เทียบ** คือรอบล่าสุดใน `reports/all-*` ของแต่ละชุด · ให้ตัวเลขยุติธรรม รัน `npm run test:report -- --only db,e2e,perf` ก่อน แล้วรัน online ต่อทันที
- เสียทั้งสองที่ = โค้ดหรือเกณฑ์ · เสียเฉพาะ online = ฐานข้อมูล เครือข่าย หรือการตั้งค่า · สาเหตุที่ขึ้นต้นว่า "น่าจะ" เดาจากข้อความ error · เพิ่มรูปแบบใหม่ได้ที่ `CAUSES` ใน `compare_local.py`
- ฐานข้อมูลคือ `DATABASE_URL` หรือค่าใน `app/server/.env` · ใช้กับ `--url` ต้องเป็น**ฐานข้อมูลเดียวกับที่เว็บนั้นใช้** · ถ้า API อยู่คนละโดเมนกับหน้าเว็บ เพิ่ม `--api https://<server>`
- ระหว่างรันมีบัญชี ADMIN ชั่วคราวในฐานข้อมูล · ไม่ส่งอีเมล · ปิด `npm run dev` ก่อนวัดความเร็ว
- ไม่ได้ทดสอบ: ปุ่มเข้าระบบด้วย Google, การส่งอีเมลจริง และ `db-tests` (เขียนลงข้อมูลตั้งต้นของฐานที่ใช้ร่วมกัน)

## unit test ไม่ได้อยู่ที่นี่

`*.test.ts` อยู่ข้างไฟล์ที่ทดสอบใน `app/client/src` และ `app/server/src` รันด้วย `npm test`

`deploy/compose.smoke.yml`: overlay that runs `docker-compose.prod.yml` against a throwaway Postgres (CI job `compose`).

`E2E_ALL_BROWSERS=1` also runs `browser.spec.ts` in Firefox, WebKit, Pixel 7 and iPhone 14 (CI sets it). Install them first with `npx playwright install firefox webkit`.

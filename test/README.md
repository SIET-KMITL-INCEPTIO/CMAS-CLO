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
| เพิ่มเคสความถูกต้อง                                 | สร้าง `e2e/tests/<เรื่อง>.spec.ts` ใช้ตัวช่วยล็อกอินใน `e2e/support/session.ts` |
| วัดความเร็ว API เทียบเกณฑ์                          | `npm run perf`                                                                  |
| **เขียนเคสวัดความเร็วเอง**                          | แก้ `performance/perf-my-tests.py` แล้วรัน `npm run perf:my`                    |
| วัดเวลาเปิดหน้าเว็บ                                 | `npm run perf:pages`                                                            |
| วัดทั้ง workflow (**ใช้ Supabase เป็นค่าเริ่มต้น**) | `npm run perf:flow` หรือ `npm run perf:flow -- --db docker`                     |

ผลวัดความเร็วอยู่ใน `reports/perf/` เปิด `report.html` · คู่มือเต็ม: [performance-test.md](../docs/markdown/dev/planning/performance-test.md)

`npm run test:report` รันราว 1 ชั่วโมง เพราะ mutation test · ข้ามได้ด้วย `-- --skip mutation` · สร้างรายงานใหม่จากผลเดิมด้วย `-- --from reports/all-<เวลา>`

`npm run test:e2e` เป็นคำสั่งของ CI: ใช้ฐานข้อมูลใน `DATABASE_URL` ตรงๆ ในเครื่องให้ใช้ `test:e2e:local`

## unit test ไม่ได้อยู่ที่นี่

`*.test.ts` อยู่ข้างไฟล์ที่ทดสอบใน `app/client/src` และ `app/server/src` รันด้วย `npm test`

`deploy/compose.smoke.yml`: overlay that runs `docker-compose.prod.yml` against a throwaway Postgres (CI job `compose`).

`E2E_ALL_BROWSERS=1` also runs `browser.spec.ts` in Firefox, WebKit, Pixel 7 and iPhone 14 (CI sets it). Install them first with `npx playwright install firefox webkit`.

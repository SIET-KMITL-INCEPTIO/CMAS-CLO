# คู่มือ Deploy

See also: [[ci-cd-plan]] · [[dev]] · [[security-rule]] · [[git-rule]]

> **สร้าง:** 2026-12-04 · **สถานะ:** โค้ดและ workflow พร้อมแล้ว แต่**ยังไม่เคย deploy จริง** และยังไม่เลือกแพลตฟอร์มของ server ([#74](https://github.com/SIET-KMITL-INCEPTIO/CMAS-CLO/issues/74))

> deploy บน server ของคณะด้วย Docker Compose: ดู [deploy-faculty.md](deploy-faculty.md) · เอกสารนี้คือทาง Vercel + GHCR

## 1. ภาพรวม

```
ผู้ใช้ ──► Vercel (client) ──/api/*──► server (image จาก GHCR) ──► Supabase
```

- **เบราว์เซอร์คุยกับโดเมนเดียว** Vercel ส่งต่อ `/api/*` ไปที่ server ([vercel.mjs](../../../../app/client/vercel.mjs)) เพราะ refresh token เป็น cookie `SameSite=Strict` ถ้าคนละโดเมน ผู้ใช้จะหลุดทุกครั้งที่รีเฟรช
- **client** deploy โดย Git integration ของ Vercel
- **server** deploy โดย [deploy.yml](../../../../.github/workflows/deploy.yml): build ครั้งเดียว → สแกน → attest → staging → คนอนุมัติ → production (digest เดิม)

| สั่งอย่างไร | ได้อะไร |
|---|---|
| push เข้า `main` | build → staging → production |
| รันเองบน `develop` หรือ `release/*` | build → staging |
| รันเองพร้อม `digest` | deploy image เก่าซ้ำ (rollback) ไม่ build ไม่ migrate |

จนกว่าจะตั้งตัวแปร `DEPLOY_PLATFORM` workflow จะทำแค่ build image ขึ้น GHCR

## 2. ตั้งค่าครั้งแรก

### 2.1 Vercel (client)

| ค่า | ตั้งเป็น |
|---|---|
| Root Directory | `app/client` |
| Production Branch | `main` (**ต้องตั้งเอง** เพราะ default branch ของ repo คือ `develop`) |
| `API_ORIGIN` | origin ของ server เช่น `https://cmas-api.example.com` ไม่มี path · ไม่ตั้งแล้ว build จะล้ม |
| `VITE_GOOGLE_CLIENT_ID` | client id ของ Google |

ห้ามตั้ง `VITE_API_URL` ใน Vercel: `vercel.mjs` ตั้งเป็น `/` ตอน build ให้แล้ว

### 2.2 Server

| env | ค่า |
|---|---|
| `DATABASE_URL` | session pooler พอร์ต 5432 · ต้องมี `sslmode=require` · `connection_limit` ต้องต่ำกว่า pool ของ Supabase (แนะนำ 8, [#133](https://github.com/SIET-KMITL-INCEPTIO/CMAS-CLO/issues/133)) |
| `JWT_SECRET` | สุ่มใหม่ต่อ environment ห้ามใช้ค่าเดียวกับเครื่องพัฒนา |
| `CORS_ORIGIN` | origin ของ client **ตรงทุกตัวอักษร** ไม่มี `/` ท้าย · ผิดแล้ว `/auth/refresh` ตอบ 403 |
| `GOOGLE_CLIENT_ID` · `ADMIN_EMAILS` | ดู `app/server/.env.example` |
| `TRUST_PROXY` | จำนวน proxy หน้า server (Vercel + ของแพลตฟอร์ม น่าจะเป็น `2`) **ยังไม่ได้ตรวจ** ให้ดู IP ใน log บน staging ว่าเป็น IP ผู้ใช้จริง |
| `SMTP_URL` · `MAIL_FROM` | ถ้าไม่ตั้ง ลิงก์เข้าระบบทางอีเมลตอบ 503 |

- รันได้ **instance เดียว** (ระบบอัปเดตสดเก็บผู้ฟังไว้ในหน่วยความจำ)
- health check: `GET /api/v1/health` · พอร์ต 3001
- ถ้าให้แพลตฟอร์ม build เอง ให้ build จาก **root ของ repo** ด้วย `-f app/server/Dockerfile.prod`

### 2.3 Google Cloud Console

เพิ่ม origin ของ client ใน Authorized JavaScript origins

### 2.4 GitHub (ต้องเป็น admin)

1. Environments `staging` และ `production`
   - secrets: `DATABASE_URL`, `DIRECT_URL`
   - variables: `API_URL`, `CLIENT_URL`
2. `production`: เปิด **Required reviewers** 1 คน และจำกัด deployment branch เป็น `main` · ถ้าไม่มี reviewer งาน production จะล้มเอง
3. repository variable `DEPLOY_PLATFORM` (ตั้งหลังทำข้อ 3)
4. ให้แพลตฟอร์มดึง `ghcr.io/siet-kmitl-inceptio/cmas-server` ได้ (เปิด package เป็น public หรือให้ token อ่าน)
5. ยังค้าง: ruleset ของ `develop` (PR + 1 approval + `CI gate`) ให้เหมือน `main` ตาม [[git-rule]]

## 3. เมื่อเลือกแพลตฟอร์มแล้ว

แก้ [.github/actions/deploy/action.yml](../../../../.github/actions/deploy/action.yml) สองขั้น

1. **Check the platform is supported:** ยอมรับชื่อแพลตฟอร์มที่เลือก
2. **Deploy:** ใส่คำสั่ง deploy `$IMAGE` (อ้างด้วย digest) และรอจน release ใหม่ทำงาน · token ของแพลตฟอร์มเป็น environment secret

## 4. ก่อน deploy ทุกครั้งที่มี migration

Supabase Free ไม่มี backup อัตโนมัติ ให้สำรองเองจากเครื่องที่มี `pg_dump` (เวอร์ชันไม่ต่ำกว่าฐานข้อมูล)

```powershell
pg_dump $env:DIRECT_URL --schema=public --format=custom --file=cmas-backup.dump
```

ไฟล์นี้มีข้อมูลนักศึกษา: เก็บนอก repo **ห้ามอัปโหลดขึ้น GitHub** (repo เป็น public รวมถึง artifact ของ Actions)

migration ต้องเป็นแบบ expand–contract (เพิ่มก่อน ลบใน release ถัดไป) ไม่งั้น rollback image ไม่ได้

## 5. Deploy และ rollback

```powershell
gh workflow run deploy.yml --ref develop
```

rollback: ใช้ digest จาก summary ของรอบก่อนหน้า (`--ref main` สำหรับ production)

```powershell
gh workflow run deploy.yml --ref main -f digest=sha256:<digest>
```

## 6. หลัง deploy

workflow รัน [smoke.mjs](../../../../scripts/smoke.mjs) ให้ (health, สิทธิ์, ลิงก์หน้าใน, `/api` บนโดเมน client, `CORS_ORIGIN`) รันเองได้

```powershell
node scripts/smoke.mjs https://<server> https://<client>
```

smoke เข้าระบบไม่ได้ และไม่ได้ตรวจว่า server ต่อฐานข้อมูลได้ ให้รันชุดเต็มต่อ (เข้าระบบ กรอกทุกฟอร์ม แล้วลบข้อมูลทดสอบ) โดย `DATABASE_URL` ต้องเป็นฐานข้อมูลของเว็บนั้น · ดู [test/README.md](../../../../test/README.md)

```powershell
npm run test:online -- --url https://<client>
```

**ที่ยังต้องตรวจมือ**

- [ ] เข้าระบบด้วย Google แล้ว**รีเฟรชหน้า** ยังอยู่ในระบบ
- [ ] เปิดสองแท็บ แก้คะแนนแท็บหนึ่ง อีกแท็บอัปเดตเอง (SSE ผ่าน Vercel)
- [ ] นำเข้าไฟล์ Excel ใหญ่ (ใกล้ 10 MB)
- [ ] Excel add-in เชื่อมต่อได้

สามข้อหลังเอกสาร Vercel ไม่ได้ระบุว่า rewrite ไปโดเมนอื่นรองรับแค่ไหน (ระบุแค่ timeout 120 วินาที) ถ้าไม่ผ่าน ทางเลือกคือใช้โดเมนของตัวเอง `app.` + `api.` แล้วตั้ง `VITE_API_URL` ชี้ `api.` โดยตรง

**Preview deployment ของ Vercel:** เข้าระบบได้ไม่ครบ เพราะ origin ไม่ตรง `CORS_ORIGIN` (refresh ตอบ 403)

# Deploy บน server ของคณะ (Docker)

See also: [[deploy]] · [[dev]] · [[security-rule]]

> **สร้าง:** 2026-12-17 · **สถานะ:** ทดสอบแล้วบนเครื่องพัฒนากับ Postgres ชั่วคราว (build, migration, หน้าเว็บ, `/api`) **ยังไม่เคยรันบน server คณะจริง**

## 1. ภาพรวม

```
ผู้ใช้ ──HTTPS──► proxy ของคณะ ──HTTP──► web (nginx :8080) ──/api──► server (:3001) ──► Supabase
                                         └──────── Docker บน server คณะ ────────┘
```

- หน้าเว็บและ API อยู่โดเมนเดียวกัน เพราะ cookie ล็อกอินเป็น `SameSite=Strict`
- เปิดออกมาพอร์ตเดียวคือ `web` และค่าเริ่มต้นรับเฉพาะจากเครื่องเดียวกัน (`127.0.0.1`) · `server` ไม่เปิดพอร์ตออกนอก Docker
- ไฟล์ทั้งหมดอยู่ใน [deploy/faculty/](../../../../deploy/faculty/compose.yml)

## 2. สิ่งที่ต้องถามผู้ดูแล server ของคณะ

ส่งข้อความนี้ให้ได้เลย

> ขอ deploy เว็บด้วย Docker ครับ/ค่ะ รบกวนสอบถาม
> 1. ใช้ subdomain อะไรได้ (เช่น `cmas.….kmitl.ac.th`)
> 2. มี reverse proxy ทำ HTTPS ให้ไหม อยู่เครื่องเดียวกับ server นี้หรือคนละเครื่อง (ถ้าคนละเครื่อง ขอ IP ของ proxy) และช่วยส่งต่อโดเมนนั้นมาที่ server พอร์ต 8080 (HTTP) โดย
>    - ส่ง header `X-Forwarded-For`
>    - รับ request body ได้อย่างน้อย 12 MB
>    - ไม่ buffer response ของ `/api/` และ timeout อย่างน้อย 11 นาที (ระบบใช้ Server-Sent Events)
> 3. ถ้าไม่มี proxy เปิดพอร์ต 80/443 และออกใบรับรอง HTTPS ได้ไหม
> 4. มี Docker Engine และ Docker Compose v2 ไหม และบัญชีของเรารัน `docker` ได้ไหม
> 5. server ออกอินเทอร์เน็ตได้ไหม: พอร์ต 5432 ไป `*.pooler.supabase.com`, 443 ไป Google, GitHub, Docker Hub และ npm
> 6. เข้า server ด้วย SSH อย่างไร (ต้องต่อ VPN ไหม)

**ต้องมี HTTPS** server จะไม่ยอมเริ่มทำงานถ้า `CORS_ORIGIN` ไม่ใช่ `https://` และ Google login ใช้กับ IP เปล่าไม่ได้

## 3. ติดตั้งครั้งแรก

รันบน server ของคณะ (Linux)

```bash
git clone https://github.com/SIET-KMITL-INCEPTIO/CMAS-CLO.git
cd CMAS-CLO/deploy/faculty
cp .env.example .env
chmod 600 .env
nano .env
```

ค่าใน `.env` ที่ต้องแก้

| ตัวแปร | ใส่อะไร |
|---|---|
| `CORS_ORIGIN` | ที่อยู่เว็บ เช่น `https://cmas.….kmitl.ac.th` ไม่มี `/` ท้าย |
| `DATABASE_URL`, `DIRECT_URL` | จาก Supabase → Connect → Session pooler · ต้องมี `sslmode=require` |
| `JWT_SECRET` | ผลของ `openssl rand -base64 48` ห้ามใช้ค่าเดียวกับเครื่องพัฒนา |
| `GOOGLE_CLIENT_ID` | client id ของ Google |
| `ADMIN_EMAILS` | อีเมลของผู้ดูแลระบบคนแรก |
| `TRUST_PROXY` | `2` ถ้ามี proxy ของคณะอยู่หน้า · `1` ถ้าไม่มี |
| `WEB_BIND` | `127.0.0.1` ถ้า proxy อยู่เครื่องเดียวกัน · ถ้าอยู่คนละเครื่อง ดูข้อ 4 |

แล้วที่ Google Cloud Console เพิ่มที่อยู่เว็บใน **Authorized JavaScript origins**

build และเปิดระบบ (ถ้าฐานข้อมูลยังไม่มีตาราง ให้ทำข้อ 6 ก่อน)

```bash
docker compose up -d --build
docker compose ps
```

`server` ต้องขึ้นว่า `healthy` แล้วลอง `curl http://localhost:8080/api/v1/health`

## 4. จำกัดว่าใครเข้าพอร์ตเว็บได้

พอร์ต 8080 ต้องเข้าได้จาก proxy เท่านั้น เพราะระบบเชื่อ header `X-Forwarded-For` ตามจำนวนชั้นใน `TRUST_PROXY` คนที่ต่อเข้าพอร์ตนี้ตรง ๆ จึงปลอม IP ได้ และหลบ rate limit ที่นับตาม IP

| proxy อยู่ที่ไหน | ตั้งค่า |
|---|---|
| เครื่องเดียวกัน | `WEB_BIND=127.0.0.1` (ค่าเริ่มต้น) ไม่ต้องทำอะไรเพิ่ม |
| คนละเครื่อง | `WEB_BIND=<IP ภายในของ server นี้>` **และ**ตั้ง firewall ตามด้านล่าง |

พอร์ตที่ Docker เปิด**ไม่ผ่านกฎของ `ufw`** ต้องใส่กฎใน chain `DOCKER-USER`

```bash
sudo iptables -I DOCKER-USER -p tcp -m conntrack --ctorigdstport 8080 --ctdir ORIGINAL ! -s <IP ของ proxy> -j DROP
```

กฎนี้หายเมื่อ reboot ให้ผู้ดูแล server บันทึกถาวร (เช่น `iptables-persistent`) หรือกั้นที่ firewall ของเครือข่ายคณะแทน แล้วลองจากเครื่องอื่นที่ไม่ใช่ proxy: `curl -m 5 http://<IP ของ server>:8080/` ต้องต่อไม่ติด

**เครื่องที่ติดตั้งไว้ก่อนแล้ว:** ค่า `WEB_BIND=0.0.0.0` ใน `.env` เดิมยังมีผล ต้องแก้เองแล้วรัน `docker compose up -d`

## 5. อัปเดตเมื่อมีโค้ดใหม่

```bash
cd CMAS-CLO/deploy/faculty
git pull
docker compose up -d --build
```

## 6. เมื่อมี migration ใหม่

**สำรองฐานข้อมูลก่อนทุกครั้ง** ([[deploy]] ข้อ 4) และถ้า Supabase ตัวนี้ใช้ร่วมกับเครื่องพัฒนา migration จะมีผลกับทุกคนทันที

```bash
docker compose run --rm --build migrate
```

คำสั่งนี้รัน `prisma migrate deploy` · `docker compose up` ไม่รัน migration ให้เอง

## 7. ตรวจหลัง deploy

- [ ] เปิด `http://<IP ของ server>:8080` จากเครื่องอื่นที่ไม่ใช่ proxy แล้วต้องเข้าไม่ได้ (ข้อ 4)
- [ ] เปิด Console ของเบราว์เซอร์ ไม่มีข้อความ `Content Security Policy` (ตอนนี้แค่รายงาน ยังไม่บล็อก ถ้าไม่มีเลยค่อยเปลี่ยนเป็นบังคับใช้ใน `Dockerfile.prod` และ `vercel.mjs`)
- [ ] เปิดเว็บ ล็อกอินด้วย Google แล้ว**รีเฟรชหน้า** ยังอยู่ในระบบ
- [ ] เปิดสองแท็บ แก้คะแนนแท็บหนึ่ง อีกแท็บอัปเดตเอง
- [ ] นำเข้าและส่งออกไฟล์ Excel
- [ ] ดาวน์โหลดไฟล์กรอกคะแนน `.xlsm` แล้วเชื่อมต่อได้

## 8. เมื่อมีปัญหา

| อาการ | ดูที่ |
|---|---|
| `server` ไม่ขึ้น `healthy` | `docker compose logs server` ส่วนใหญ่คือค่าใน `.env` ผิด |
| log มี `Database connection FAILED` | `DATABASE_URL` ผิด หรือ server คณะออกพอร์ต 5432 ไม่ได้ |
| ล็อกอินได้แต่รีเฟรชแล้วหลุด | `CORS_ORIGIN` ไม่ตรงกับที่อยู่ในเบราว์เซอร์ทุกตัวอักษร |
| ไม่มีปุ่ม Google หรือ Google ฟ้อง origin | ยังไม่ได้เพิ่มโดเมนใน Google Cloud Console · ถ้าเพิ่งแก้ `GOOGLE_CLIENT_ID` ต้อง `--build` ใหม่ |
| proxy ของคณะขึ้น 502 | proxy อยู่คนละเครื่องแต่ `WEB_BIND` ยังเป็น `127.0.0.1` (ข้อ 4) |
| 413 ตอนอัปโหลด | proxy ของคณะจำกัดขนาด body |
| แท็บอื่นไม่อัปเดตเอง | proxy ของคณะ buffer response ของ `/api/` |

รัน `server` ได้ **ตัวเดียว** ห้าม `--scale` (ระบบอัปเดตสดเก็บผู้ฟังไว้ในหน่วยความจำ)

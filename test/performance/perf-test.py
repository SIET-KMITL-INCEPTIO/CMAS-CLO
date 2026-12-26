# -*- coding: utf-8 -*-
"""วัดความเร็ว API ของ CMAS เทียบ NFR-01…03 แล้วสร้างกราฟด้วย perf-report.py

    npm run perf                    # Postgres ชั่วคราวใน Docker (ค่าเริ่มต้น)
    npm run perf -- --db env        # ฐานข้อมูลใน DATABASE_URL หรือ app/server/.env
    npm run perf -- --users 1,20    # เปลี่ยนขั้นจำนวนผู้ใช้พร้อมกัน

สคริปต์เปิดเซิร์ฟเวอร์ของตัวเองคนละพอร์ตกับ `npm run dev` (ปลดเพดาน rate limit และใช้
JWT_SECRET ที่สุ่มใหม่) จึงไม่ยุ่งกับเซิร์ฟเวอร์ที่เปิดค้างอยู่
--db env เขียนรายวิชา PERF-* ลงฐานข้อมูลนั้นแล้วลบเมื่อจบ และไม่ยิงหลายผู้ใช้พร้อมกัน
จนกว่าจะสั่ง --users เอง เพราะอาจเป็นฐานข้อมูลที่ทีมใช้ร่วมกัน

ต้องมี: Docker (ยกเว้น --db env), pip install matplotlib openpyxl
คู่มือ: docs/markdown/dev/planning/performance-test.md
"""
import argparse
import base64
import csv
import hashlib
import hmac
import http.client
import io
import json
import math
import os
import platform
import re
import secrets
import shutil
import subprocess
import sys
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path

from openpyxl import load_workbook

ROOT = Path(__file__).resolve().parents[2]
PORT = 3190
API = '/api/v1'
IMAGE = 'postgres:17'  # รุ่นหลักเดียวกับ Supabase
WARMUP = 3
MIN_SAMPLES = 5
ENDPOINT_BUDGET_S = 15  # ฐานข้อมูลไกล: หยุดเก็บเมื่อครบเวลานี้และได้อย่างน้อย MIN_SAMPLES

# (ชื่อในรายงาน, path, NFR, เกณฑ์ ms) — query string ตรงกับที่หน้าเว็บเรียก (features/*/*.api.ts)
ENDPOINTS = [
    ('ตารางคะแนน', '/courses/{c}/scores?perPage=200&page=1', 'NFR-01', 2000),
    ('รายชื่อนักศึกษา', '/courses/{c}/students?perPage=100', 'NFR-01', 2000),
    ('กิจกรรม', '/courses/{c}/activities', 'NFR-01', 2000),
    ('ผลรายนักศึกษา', '/courses/{c}/dashboard/students', 'NFR-01', 2000),
    ('attainment ราย CLO', '/courses/{c}/dashboard/attainment', 'NFR-02', 1000),
    ('สรุปรายวิชา', '/courses/{c}/dashboard/summary', 'NFR-02', 1000),
    ('นักศึกษากลุ่มเสี่ยง', '/courses/{c}/dashboard/at-risk', 'NFR-02', 1000),
]
IMPORT = ('นำเข้าคะแนน 500 แถว', 'NFR-03', 10000)


STARTED = time.perf_counter()


def say(text):
    print(text, flush=True)


def phase(text):
    say(f'[{time.perf_counter() - STARTED:3.0f} s] {text}')


def tool(name):
    path = shutil.which(name)
    if not path:
        sys.exit(f'ไม่พบคำสั่ง {name}')
    return path


def run(args, **kw):
    done = subprocess.run(args, cwd=ROOT, capture_output=True, text=True, encoding='utf-8',
                          errors='replace', **kw)
    if done.returncode:
        raise RuntimeError(f'{Path(args[0]).stem} {" ".join(args[1:4])} ล้มเหลว\n'
                           f'{(done.stdout + done.stderr)[-2000:]}')
    return done.stdout


# ── ฐานข้อมูลและเซิร์ฟเวอร์ ──────────────────────────────────────────────

def start_postgres(name):
    run([tool('docker'), 'run', '-d', '--rm', '--name', name, '-e', 'POSTGRES_PASSWORD=postgres',
         '-e', 'POSTGRES_DB=cmas_perf', '-p', '127.0.0.1::5432', IMAGE])
    port = run([tool('docker'), 'port', name, '5432/tcp']).strip().rsplit(':', 1)[1]
    # ตรวจผ่าน TCP: ตอน initdb เซิร์ฟเวอร์ชั่วคราวรับเฉพาะ unix socket
    for _ in range(120):
        ready = subprocess.run([tool('docker'), 'exec', name, 'pg_isready', '-h', '127.0.0.1'],
                               capture_output=True)
        if ready.returncode == 0:
            return f'postgresql://postgres:postgres@127.0.0.1:{port}/cmas_perf'
        time.sleep(0.5)
    raise RuntimeError('Postgres ไม่พร้อมภายใน 60 วินาที')


def env_database_url():
    if os.environ.get('DATABASE_URL'):
        return os.environ['DATABASE_URL']
    file = ROOT / 'app/server/.env'
    found = file.exists() and re.search(r'^DATABASE_URL=["\']?([^"\'\r\n]+)',
                                        file.read_text(encoding='utf-8'), re.M)
    if not found:
        sys.exit('--db env ต้องมี DATABASE_URL ใน environment หรือ app/server/.env')
    return found.group(1)


def seed(db_url, mode):
    out = run([tool('npx'), 'tsx', 'test/performance/data/seed-perf.ts', mode],
              env={**os.environ, 'DATABASE_URL': db_url})
    return json.loads(out.strip().splitlines()[-1]) if mode == 'up' else None


@contextmanager
def prepared_database(kind, connections=None):
    """build เซิร์ฟเวอร์ + ฐานข้อมูลที่ seed แล้ว · ออกจาก with แล้วลบทุกอย่างที่สร้าง"""
    container = f'cmas-perf-{os.getpid()}' if kind == 'docker' else None
    db_url, seeded = None, False
    try:
        with ThreadPoolExecutor(1) as pool:
            build = pool.submit(run, [tool('npm'), 'run', 'build:server'])
            if container:
                db_url = start_postgres(container)
                run([tool('npx'), 'prisma', 'migrate', 'deploy', '--schema=database/schema.prisma'],
                    env={**os.environ, 'DATABASE_URL': db_url, 'DIRECT_URL': db_url})
            else:
                db_url = env_database_url()
            if connections:
                db_url = re.sub(r'([?&])connection_limit=\d+&?', r'\1', db_url).rstrip('?&')
                db_url += f'{"&" if "?" in db_url else "?"}connection_limit={connections}'
            seeded = True  # ตั้งก่อน seed: ถ้าล้มกลางทางก็ยังต้องลบ
            data = seed(db_url, 'up')
            build.result()
        yield db_url, data
    finally:
        if container:
            subprocess.run([tool('docker'), 'rm', '-f', container], capture_output=True)
        elif seeded:
            seed(db_url, 'down')


def run_facts(started, kind, connections=None):
    """เงื่อนไขของรอบนี้ ที่หัวรายงาน"""
    commit = run([tool('git'), 'rev-parse', '--short', 'HEAD']).strip()
    dirty = bool(run([tool('git'), 'status', '--porcelain', '--', 'app/server', 'database',
                      'test/performance/data']).strip())
    return {'startedAt': started.isoformat(timespec='seconds'), 'commit': commit, 'dirty': dirty,
            'db': (f'{IMAGE} (Docker เครื่องเดียวกัน)' if kind == 'docker'
                   else 'DATABASE_URL ของเครื่องนี้')
            + (f' · connection_limit={connections}' if connections else ''),
            'machine': f'{platform.system()} {platform.release()} · {os.cpu_count()} threads'}


class Server:
    """dist/index.js หนึ่ง process · NODE_ENV=test ไม่เขียน log จึงไม่ถ่วงเวลาที่วัด"""

    def __init__(self, db_url, secret, node_env, log_path):
        self.log_path = log_path
        self.log = open(log_path, 'wb')
        self.proc = subprocess.Popen(
            [tool('node'), 'app/server/dist/index.js'], cwd=ROOT, stdout=self.log,
            stderr=subprocess.STDOUT,
            env={**os.environ, 'NODE_ENV': node_env, 'PORT': str(PORT), 'DATABASE_URL': db_url,
                 'JWT_SECRET': secret, 'GOOGLE_CLIENT_ID': 'perf-test',
                 'RATE_LIMIT_MAX': '10000000', 'NO_COLOR': '1'})

    def __enter__(self):
        for _ in range(120):
            if self.proc.poll() is not None:
                break
            try:
                if Client(None).get('/health')[0] == 200:
                    return self
            except OSError:
                time.sleep(0.25)
        self.stop()
        raise RuntimeError('เซิร์ฟเวอร์ไม่ขึ้น\n'
                           + self.log_path.read_text(encoding='utf-8', errors='replace')[-2000:])

    def __exit__(self, *_):
        self.stop()

    def stop(self):
        self.proc.kill()
        self.proc.wait()
        self.log.close()

    def queries(self):
        # `SELECT 1` คือการตรวจ connection ของ Prisma pool เกิดเป็นครั้งคราว ไม่ใช่ของคำขอ
        log = self.log_path.read_bytes()
        return log.count(b'db query') - log.count(b'query: "SELECT 1"')

    def settled_queries(self):
        """จำนวน query ใน log เมื่อนิ่งแล้ว (pino-pretty เขียนช้ากว่า response เล็กน้อย)"""
        last, still = self.queries(), 0
        while still < 3:
            time.sleep(0.1)
            now = self.queries()
            still = still + 1 if now == last else 0
            last = now
        return last


# ── HTTP ─────────────────────────────────────────────────────────────────

def access_token(user_id, secret):
    """HS256 รูปเดียวกับ app/server/src/lib/jwt.ts (แบบเดียวกับ test/e2e/support/session.ts)"""
    def part(raw):
        return base64.urlsafe_b64encode(raw).rstrip(b'=')
    now = int(time.time())
    body = (part(json.dumps({'alg': 'HS256'}).encode()) + b'.'
            + part(json.dumps({'sub': user_id, 'role': 'INSTRUCTOR', 'typ': 'access',
                               'jti': str(uuid.uuid4()), 'iat': now, 'exp': now + 7200}).encode()))
    return (body + b'.' + part(hmac.new(secret.encode(), body, hashlib.sha256).digest())).decode()


class Client:
    """การเชื่อมต่อเดียวที่ใช้ซ้ำ เหมือนแท็บเบราว์เซอร์หนึ่งแท็บ"""

    def __init__(self, token):
        self.conn = http.client.HTTPConnection('127.0.0.1', PORT, timeout=120)
        self.headers = {'Authorization': f'Bearer {token}'} if token else {}

    def send(self, method, path, body=None, content_type=None):
        headers = {**self.headers, **({'Content-Type': content_type} if content_type else {})}
        started = time.perf_counter()
        self.conn.request(method, API + path, body, headers)
        response = self.conn.getresponse()
        data = response.read()
        return response.status, (time.perf_counter() - started) * 1000, data

    def get(self, path):
        return self.send('GET', path)

    def must(self, *args):
        status, ms, data = self.send(*args)
        if status != 200:
            raise RuntimeError(f'{args[0]} {args[1]} ตอบ {status}: {data[:300].decode("utf-8", "replace")}')
        return ms, data


# ── การวัด ───────────────────────────────────────────────────────────────

def measure_single(client, course, samples):
    rows = []
    for name, path, nfr, limit in ENDPOINTS:
        url = path.format(c=course)
        for _ in range(WARMUP):
            client.must('GET', url)
        started = time.perf_counter()
        for n in range(samples):
            if n >= MIN_SAMPLES and time.perf_counter() - started > ENDPOINT_BUDGET_S:
                break
            rows.append(('single', name, 1, client.must('GET', url)[0], 200))
        say(f'  {name}: มัธยฐาน {sorted(r[3] for r in rows if r[1] == name)[(n + 1) // 2]:.0f} ms')
    return rows


def filled_template(template, round_no):
    """กรอกเทมเพลตที่ระบบสร้างเอง: ทุกช่องต่างจากรอบก่อน จึงถูกเขียนจริงทุกช่อง"""
    book = load_workbook(io.BytesIO(template))
    sheet = book.worksheets[0]
    head = next(r for r in range(1, 40) if sheet.cell(r, 1).value == 'รหัสนักศึกษา')
    columns = [c for c in range(3, sheet.max_column + 1) if sheet.cell(head, c).value]
    count = 0
    for r in range(head + 1, sheet.max_row + 1):
        code = sheet.cell(r, 1).value
        if not code:
            continue
        count += 1
        for order, c in enumerate(columns, 1):
            sheet.cell(r, c).value = (int(code) + order + round_no) % 11
    out = io.BytesIO()
    book.save(out)
    return out.getvalue(), count


def measure_import(client, course, rounds):
    template = client.must('GET', f'/courses/{course}/scores/template')[1]
    rows = []
    for n in range(1, rounds + 1):
        workbook, count = filled_template(template, n)
        if count != 500:
            raise RuntimeError(f'เทมเพลตมี {count} แถว ต้องเป็น 500')
        mark = uuid.uuid4().hex
        body = (f'--{mark}\r\nContent-Disposition: form-data; name="file"; filename="perf.xlsx"\r\n'
                'Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
                '\r\n\r\n').encode() + workbook + f'\r\n--{mark}--\r\n'.encode()
        check_ms, data = client.must('POST', f'/courses/{course}/scores/import/preview', body,
                                     f'multipart/form-data; boundary={mark}')
        preview = json.loads(data)['data']
        if preview['summary']['ok'] != 500:
            raise RuntimeError(f'นำเข้าไม่ผ่านทุกแถว: {preview["summary"]}')
        save_ms, _ = client.must('POST', f'/courses/{course}/scores/import/commit',
                                 json.dumps({'previewToken': preview['previewToken']}),
                                 'application/json')
        rows.append(('import', IMPORT[0], 1, check_ms + save_ms, 200))
        say(f'  รอบ {n}: ตรวจไฟล์ {check_ms:.0f} ms + บันทึก {save_ms:.0f} ms')
    return rows


def measure_load(token, course, steps, seconds):
    """ผู้ใช้แต่ละคนวนเปิดทุก endpoint ต่อเนื่องไม่หยุดคิด: หนักกว่าการใช้งานจริง"""
    rows, throughput = [], {}
    paths = [(name, path.format(c=course)) for name, path, *_ in ENDPOINTS]
    for users in steps:
        gate = threading.Barrier(users + 1)

        def one_user(index):
            client, mine = Client(token), []
            gate.wait()
            deadline, n = time.perf_counter() + seconds, index
            while time.perf_counter() < deadline:
                name, url = paths[n % len(paths)]
                n += 1
                started = time.perf_counter()
                try:
                    status, ms, _ = client.get(url)
                except (OSError, http.client.HTTPException):
                    status, ms = 0, (time.perf_counter() - started) * 1000
                    client = Client(token)
                mine.append(('load', name, users, ms, status))
            return mine

        with ThreadPoolExecutor(users) as pool:
            jobs = [pool.submit(one_user, i) for i in range(users)]
            gate.wait()
            started = time.perf_counter()
            step = [row for job in jobs for row in job.result()]
            elapsed = time.perf_counter() - started
        good = sum(r[4] == 200 for r in step)
        throughput[users] = good / elapsed
        rows += step
        say(f'  {users} คน: {good / elapsed:.0f} req/s · ผิดพลาด {len(step) - good}')
    return rows, throughput


def count_queries(server, client, courses):
    # คำขอแรกหลังเซิร์ฟเวอร์เริ่มมี query ของการเริ่มระบบปนมา จึงยิงทิ้งหนึ่งครั้งก่อนนับ
    client.must('GET', ENDPOINTS[0][1].format(c=next(iter(courses.values()))))
    counts, before = {}, server.settled_queries()
    for name, path, *_ in ENDPOINTS:
        counts[name] = {}
        for size, course in courses.items():
            client.must('GET', path.format(c=course))
            after = server.settled_queries()
            counts[name][size], before = after - before, after
        say(f'  {name}: ' + ' · '.join(f'{s} คน = {n}' for s, n in counts[name].items()))
    if not any(n for sizes in counts.values() for n in sizes.values()):
        raise RuntimeError('ไม่พบ "db query" ใน log ของเซิร์ฟเวอร์ จึงนับ query ไม่ได้')
    return counts


# ── สรุป ─────────────────────────────────────────────────────────────────

def percentile(values, p):
    """nearest-rank: เป็นค่าที่วัดได้จริงเสมอ"""
    ordered = sorted(values)
    return ordered[max(0, math.ceil(p / 100 * len(ordered)) - 1)]


def stats(rows):
    ms = [r[3] for r in rows]
    return {'n': len(ms), 'p50': percentile(ms, 50), 'p95': percentile(ms, 95), 'max': max(ms)}


def summarize(meta, rows, throughput, queries):
    nfr = []
    for name, code, limit in [(n, c, l) for n, _, c, l in ENDPOINTS] + [IMPORT]:
        s = stats([r for r in rows if r[1] == name and r[0] != 'load'])
        nfr.append({'name': name, 'nfr': code, 'limitMs': limit, **s, 'pass': s['p95'] < limit})
    load = []
    for users, rate in throughput.items():
        step = [r for r in rows if r[0] == 'load' and r[2] == users]
        load.append({'users': users, 'reqPerSec': rate, 'errors': sum(r[4] != 200 for r in step),
                     **stats(step)})
    return {'meta': meta, 'nfr': nfr, 'load': load,
            'queries': [{'name': n, 'bySize': c, 'pass': len(set(c.values())) == 1}
                        for n, c in queries.items()]}


def main():
    ap = argparse.ArgumentParser(description='วัดความเร็ว API ของ CMAS แล้วสร้างกราฟ')
    ap.add_argument('--db', choices=['docker', 'env'], default='docker')
    ap.add_argument('--samples', type=int, default=20, help='จำนวนครั้งต่อ endpoint')
    ap.add_argument('--imports', type=int, default=3, choices=range(1, 11), metavar='1-10',
                    help='จำนวนรอบนำเข้า (ระบบจำกัด 10 ครั้งต่อนาที)')
    ap.add_argument('--users', help='ขั้นจำนวนผู้ใช้ เช่น 1,10,25,50')
    ap.add_argument('--seconds', type=float, default=4, help='วินาทีต่อขั้นผู้ใช้')
    ap.add_argument('--connections', type=int, metavar='N',
                    help='แทน connection_limit เมื่อเซิร์ฟเวอร์อื่นใช้ฐานข้อมูลเดียวกันอยู่')
    ap.add_argument('--out', type=Path, help='โฟลเดอร์ผล (ค่าเริ่มต้น reports/perf/<เวลา>)')
    args = ap.parse_args()
    if args.samples < 1:
        ap.error('--samples ต้องมากกว่า 0')
    steps = ([int(u) for u in args.users.split(',')] if args.users
             else [1, 10, 25, 50] if args.db == 'docker' else [])
    if any(u < 1 for u in steps):
        ap.error('--users ต้องมากกว่า 0')

    started = datetime.now()
    out = (args.out or ROOT / 'reports/perf' / started.strftime('%Y-%m-%d_%H%M%S')).resolve()
    out.mkdir(parents=True, exist_ok=True)
    secret = secrets.token_hex(32)
    phase('เตรียม: build เซิร์ฟเวอร์ และฐานข้อมูล')
    with prepared_database(args.db, args.connections) as (db_url, data):
        courses, token = data['courses'], access_token(data['userId'], secret)

        with Server(db_url, secret, 'test', out / 'server.log'):
            client = Client(token)
            phase('วัดทีละคำขอ (200 คน / 20 กิจกรรม)')
            rows = measure_single(client, courses['200'], args.samples)
            throughput = {}
            if steps:
                phase('วัดหลายผู้ใช้พร้อมกัน')
                load_rows, throughput = measure_load(token, courses['200'], steps, args.seconds)
                rows += load_rows
            phase('วัดนำเข้า 500 แถว (10,000 ช่อง)')
            rows += measure_import(client, courses['500'], args.imports)

        phase('นับ query ต่อคำขอ')
        with Server(db_url, secret, 'development', out / 'server.log') as server:
            queries = count_queries(server, Client(token), courses)
    (out / 'server.log').unlink()

    meta = {**run_facts(started, args.db, args.connections), 'secondsPerStep': args.seconds}
    summary = summarize(meta, rows, throughput, queries)
    with open(out / 'samples.csv', 'w', newline='', encoding='utf-8-sig') as f:
        writer = csv.writer(f)
        writer.writerow(['phase', 'name', 'users', 'ms', 'status'])
        writer.writerows((p, n, u, f'{ms:.2f}', s) for p, n, u, ms, s in rows)
    (out / 'summary.json').write_text(json.dumps(summary, ensure_ascii=False, indent=2) + '\n',
                                      encoding='utf-8')
    subprocess.run([sys.executable, str(ROOT / 'test/performance/perf-report.py'), str(out)], check=True)
    failed = ([r['name'] for r in summary['nfr'] if not r['pass']]
              + [f'{q["name"]} (N+1)' for q in summary['queries'] if not q['pass']]
              + [f'{s["users"]} คน (ผิดพลาด {s["errors"]})' for s in summary['load'] if s['errors']])
    say('ไม่ผ่าน: ' + ', '.join(failed) if failed else 'ผ่านทุกเกณฑ์')
    return 1 if failed else 0


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    sys.stderr.reconfigure(encoding='utf-8')
    sys.exit(main())

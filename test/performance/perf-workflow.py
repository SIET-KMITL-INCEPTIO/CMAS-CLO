# -*- coding: utf-8 -*-
"""วัดเวลาตอบของ API ตลอด workflow ตั้งแต่สร้างบัญชีจนลบข้อมูล ที่วิชา 50, 200, 500 คน

    npm run perf:flow                   # Supabase (DATABASE_URL หรือ app/server/.env)
    npm run perf:flow -- --rounds 9     # เก็บตัวอย่างมากขึ้น สำหรับตัวเลขที่จะลงเล่ม
    npm run perf:flow -- --db docker    # Postgres ชั่วคราวในเครื่อง
    npm run perf:flow -- --clean        # ลบข้อมูลที่ค้างจากรอบที่ถูกปิดกลางทาง

ทุกรอบทำขั้นเดียวกันด้วยข้อมูลชุดเดียวกัน ต่างกันแค่จำนวนนักศึกษา และสลับขนาดไปทุกรอบ
(50, 200, 500, 50, …) เครือข่ายที่ช้าลงระหว่างวัดจึงกระทบทุกขนาดเท่ากัน
คำขอที่ล้มเหลวถูกจดในรายงาน ไม่มีการลองซ้ำ · ขั้นที่ล้มไม่นำเวลามาคิด ขั้นที่สำเร็จก่อนหน้ายังนับ
เขียนเฉพาะบัญชี flow-*@flow.cmas.test และรายวิชา FLOW-* แล้วลบเมื่อจบ ไม่มีการส่งอีเมลจริง

ต้องมี: pip install matplotlib openpyxl
คู่มือ: docs/markdown/dev/planning/performance-test.md
"""
import argparse
import csv
import http.client
import importlib.util
import io
import json
import os
import re
import secrets
import subprocess
import sys
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path

from openpyxl import load_workbook


def _load(file):
    spec = importlib.util.spec_from_file_location(file.replace('-', '_'),
                                                  Path(__file__).with_name(f'{file}.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


perf, report = _load('perf-test'), _load('perf-report')
plt = report.plt

SIZES = (50, 200, 500)
CLOS, ACTIVITIES, MAX_SCORE = 5, 20, 10  # เท่ากับ test/performance/data/seed-perf.ts
DELETES = 5  # ลบทีละรายการอย่างละเท่านี้ทุกขนาด ที่เหลือหายไปพร้อมรายวิชา
GIVE_UP = 3  # ล้มติดกันเท่านี้ = ระบบใช้ไม่ได้ ไม่ใช่สะดุดชั่วคราว
CLEAN_TRIES = 4
MAX_ROUNDS = 9  # ขอลิงก์อีเมลได้ 30 ครั้ง / 15 นาที (auth.route.ts): 9 × 3 + อุ่นเครื่อง + ADMIN = 29
XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

ACCOUNT, LOGIN, COURSE, CLO, OBJECTIVE, ACTIVITY, ROSTER, SCORES, RESULTS, PLAN, GRADE, \
    DELETE_ONE, DELETE_COURSE, SUSPEND = STEPS = [
        'สร้างบัญชี', 'เข้าสู่ระบบ', 'สร้างรายวิชา', 'CLO', 'จุดประสงค์', 'กิจกรรม',
        'นักศึกษา (Excel)', 'คะแนน (Excel)', 'ผลลัพธ์', 'แผนพัฒนาผู้เรียน', 'ตัดเกรด',
        'ลบทีละรายการ', 'ลบรายวิชา', 'ระงับบัญชี']

# (ชื่อ, NFR, เกณฑ์ ms, ขนาดที่ใช้ตัดสิน, ป้ายของคำขอที่รวมกันเป็นหนึ่งครั้ง)
LIMITS = [
    ('รายชื่อนักศึกษา', 'NFR-01', 2000, 200, ['GET students']),
    ('ตารางคะแนน', 'NFR-01', 2000, 200, ['GET scores']),
    ('ผลรายนักศึกษา', 'NFR-01', 2000, 200, ['GET dashboard/students']),
    ('attainment ราย CLO', 'NFR-02', 1000, 200, ['GET dashboard/attainment']),
    ('สรุปรายวิชา', 'NFR-02', 1000, 200, ['GET dashboard/summary']),
    ('นักศึกษากลุ่มเสี่ยง', 'NFR-02', 1000, 200, ['GET dashboard/at-risk']),
    ('นำเข้าคะแนน 500 แถว', 'NFR-03', 10000, 500,
     ['POST scores/import/preview', 'POST scores/import/commit']),
]


def flow_db(db_url, *args):
    out = perf.run([perf.tool('npx'), 'tsx', 'test/performance/data/flow-db.ts', *args],
                   env={**os.environ, 'DATABASE_URL': db_url})
    return json.loads(out.strip().splitlines()[-1])


class Session:
    """คนหนึ่งคนที่ใช้ระบบ · ทุกคำขอถูกจดลง rows ยกเว้น untimed"""

    def __init__(self, rows, log_path):
        self.client, self.rows, self.log = perf.Client(None), rows, log_path
        self.tag, self.step = None, ''  # tag = (รอบ, ขนาด)

    def send(self, method, path, body=None, *, label=None, raw=None, content_type=None,
             timed=True):
        if raw is None and body is not None:
            raw, content_type = json.dumps(body), 'application/json'
        status, ms, data = self.client.send(method, path, raw, content_type)
        if not 200 <= status < 300:
            raise RuntimeError(f'[{self.step}] {method} {path} ตอบ {status}: '
                               f'{data[:400].decode("utf-8", "replace")}')
        if timed and self.tag:
            self.rows.append({'round': self.tag[0], 'students': self.tag[1], 'step': self.step,
                              'request': f'{method} {label or path}', 'status': status, 'ms': ms})
        try:
            return json.loads(data)
        except ValueError:
            return data  # ไฟล์ .xlsx

    def data(self, *args, **kw):
        return self.send(*args, **kw)['data']

    def sign_in(self, email):
        """ลิงก์จริงจากระบบ: ไม่ตั้ง SMTP_URL เซิร์ฟเวอร์จึงพิมพ์ลิงก์ลง log แทนการส่งอีเมล"""
        start = self.log.stat().st_size
        self.send('POST', '/auth/email-link', {'email': email})
        for _ in range(250):
            found = re.search(rb'/auth/link#([\w-]{43})', self.log.read_bytes()[start:])
            if found:
                break
            time.sleep(0.02)
        else:
            raise RuntimeError('ไม่พบลิงก์เข้าสู่ระบบใน log ของเซิร์ฟเวอร์')
        got = self.data('POST', '/auth/email-link/verify', {'token': found[1].decode()})
        self.client.headers = {'Authorization': f'Bearer {got["accessToken"]}'}

    def import_excel(self, course, kind, fill, expected):
        """ดาวน์โหลดเทมเพลต → กรอก (ไม่นับเวลา) → ตรวจไฟล์ → บันทึก"""
        url = f'/courses/{course}/{kind}'
        book = load_workbook(io.BytesIO(
            self.send('GET', f'{url}/template', label=f'{kind}/template')))
        sheet = book.worksheets[0]
        head = next(r for r in range(1, 40) if sheet.cell(r, 1).value == 'รหัสนักศึกษา')
        fill(sheet, head)
        out, mark = io.BytesIO(), uuid.uuid4().hex
        book.save(out)
        raw = (f'--{mark}\r\nContent-Disposition: form-data; name="file"; filename="flow.xlsx"\r\n'
               f'Content-Type: {XLSX}\r\n\r\n').encode() + out.getvalue() + f'\r\n--{mark}--\r\n'.encode()
        preview = self.data('POST', f'{url}/import/preview', raw=raw,
                            label=f'{kind}/import/preview',
                            content_type=f'multipart/form-data; boundary={mark}')
        summary = preview['summary']
        if summary.get('ok', summary.get('add')) != expected:
            raise RuntimeError(f'นำเข้า {kind} ไม่ครบ {expected} แถว: {summary}')
        self.send('POST', f'{url}/import/commit', {'previewToken': preview['previewToken']},
                  label=f'{kind}/import/commit')


def fill_roster(size):
    def fill(sheet, head):
        for i in range(size):
            sheet.cell(head + 1 + i, 1).value = str(68_000_001 + i)
            sheet.cell(head + 1 + i, 2).value = f'นักศึกษาทดสอบ {i + 1}'
    return fill


def fill_scores(size):
    def fill(sheet, head):
        columns = [c for c in range(3, sheet.max_column + 1) if sheet.cell(head, c).value]
        if len(columns) != ACTIVITIES:
            raise RuntimeError(f'เทมเพลตคะแนนมี {len(columns)} กิจกรรม ต้องเป็น {ACTIVITIES}')
        for i in range(size):
            for order, c in enumerate(columns):
                sheet.cell(head + 1 + i, c).value = (i * 7 + order * 3) % (MAX_SCORE + 1)
    return fill


def check(what, got, want):
    if got != want:
        raise RuntimeError(f'{what}: ได้ {got} ต้องเป็น {want}')


def workflow(admin, rows, log_path, run_id, n, tag, fail):
    """หนึ่งรอบ: บัญชีใหม่ → รายวิชาที่มีข้อมูลครบ → ลบ · คืนจำนวนแถวก่อนลบ"""
    size, name = tag[1], f'{run_id}-{n:02d}'
    admin.tag = tag
    me = Session(rows, log_path)
    me.tag = tag

    admin.step = ACCOUNT
    admin.client.conn.close()
    email = f'flow-{name}@flow.cmas.test'
    user = admin.data('POST', '/users', {'email': email, 'name': f'ผู้สอนทดสอบ {name}',
                                         'role': 'INSTRUCTOR'})
    me.step = LOGIN
    me.sign_in(email)

    me.step = COURSE
    course = me.data('POST', '/courses', {'code': f'FLOW-{name}', 'name': f'ทดสอบ workflow {size} คน',
                                          'semester': 1, 'year': 2569})['id']
    at = f'/courses/{course}'
    me.step = CLO
    clos = [me.data('POST', f'{at}/clos', {'number': i + 1, 'description': f'ผลลัพธ์การเรียนรู้ {i + 1}',
                                           'weight': 100 / CLOS, 'bloomLevel': 'APPLY'},
                    label='clos')['id'] for i in range(CLOS)]
    me.step = OBJECTIVE
    objectives = [me.data('POST', f'/clos/{clo}/objectives',
                          {'number': 1, 'description': 'จุดประสงค์ทดสอบ', 'weight': 100},
                          label='objectives')['id'] for clo in clos]
    me.step = ACTIVITY
    activities = [me.data('POST', f'{at}/activities',
                          {'name': f'กิจกรรม {i + 1}', 'type': 'TEST', 'maxScore': MAX_SCORE,
                           'weight': 100 / ACTIVITIES}, label='activities')['id']
                  for i in range(ACTIVITIES)]
    me.send('PUT', f'{at}/criteria', {'cells': [
        {'activityId': a, 'objectiveId': objectives[i % CLOS], 'weight': 100}
        for i, a in enumerate(activities)]}, label='criteria')

    me.step = ROSTER
    me.import_excel(course, 'students', fill_roster(size), size)
    students = me.data('GET', f'{at}/students?perPage=100', label='students')
    me.step = SCORES
    me.import_excel(course, 'scores', fill_scores(size), size)
    me.send('GET', f'{at}/scores?perPage=200&page=1', label='scores')

    me.step = RESULTS
    for part in ('summary', 'attainment', 'at-risk', 'students'):
        me.send('GET', f'{at}/dashboard/{part}', label=f'dashboard/{part}')
    me.step = PLAN
    plan = f'/students/{students[0]["id"]}/remediation-plans/{clos[0]}'
    me.send('PUT', plan, {'plan': 'สอบซ่อมบทที่ 1'}, label='remediation-plan')
    me.step = GRADE
    try:
        me.send('POST', f'{at}/grading/run', label='grading/run')
        me.send('DELETE', f'{at}/grading?confirm=true', label='grading')
    except RuntimeError as err:  # ไม่มีขั้นใดต่อจากนี้ต้องใช้เกรด จึงวัดการลบต่อได้
        fail(GRADE, str(err))

    # ข้อมูลเข้าครบจริงก่อนเริ่มลบ (ไม่นับเวลา)
    full = me.data('GET', f'{at}/impact', timed=False)
    for key, want in {'clos': CLOS, 'objectives': CLOS, 'activities': ACTIVITIES,
                      'criteria': ACTIVITIES, 'students': size, 'scores': size * ACTIVITIES,
                      'remediationPlans': 1}.items():
        check(f'จำนวน {key} ก่อนลบ', full[key], want)

    me.step = DELETE_ONE
    me.send('DELETE', plan, label='remediation-plan')
    for label, ids in (('students', [s['id'] for s in students]), ('activities', activities),
                       ('objectives', objectives), ('clos', clos)):
        for item in ids[:DELETES]:
            me.send('DELETE', f'/{label}/{item}?confirm=true', label=label)
    left = me.data('GET', f'{at}/impact', timed=False)
    check('นักศึกษาหลังลบทีละรายการ', left['students'], size - DELETES)
    check('CLO หลังลบทีละรายการ', left['clos'], CLOS - DELETES)

    me.step = DELETE_COURSE
    me.send('DELETE', f'{at}?confirm=true', label='courses')
    check('สถานะเมื่อเปิดรายวิชาที่ลบแล้ว', me.client.get(at)[0], 404)
    admin.step = SUSPEND
    # ADMIN ว่างมาทั้งรอบ: เซิร์ฟเวอร์ปิด connection ที่ว่างเกิน 72 วินาที จึงเปิดใหม่
    admin.client.conn.close()
    admin.send('PATCH', f'/users/{user["id"]}/status', {'isActive': False}, label='users/status')
    check('สถานะเมื่อใช้บัญชีที่ถูกระงับ', me.client.get('/auth/me')[0], 401)
    return full


# ── สรุปและกราฟ ──────────────────────────────────────────────────────────

def per_round(rows, size, keep):
    """เวลารวมของคำขอที่ keep เลือก แยกตามรอบ"""
    totals = {}
    for r in rows:
        if r['students'] == size and keep(r):
            totals[r['round']] = totals.get(r['round'], 0) + r['ms']
    return list(totals.values())


def middle(values):
    return perf.percentile(values, 50) if values else None


def summarize(meta, rows, impact, failures, database):
    steps = []
    for step in STEPS:
        by_size, requests = {}, 0
        for size in SIZES:
            ms = per_round(rows, size, lambda r: r['step'] == step)
            if ms:
                requests = sum(r['step'] == step and r['students'] == size for r in rows) // len(ms)
            by_size[str(size)] = {'p50': middle(ms), 'min': min(ms, default=None),
                                  'max': max(ms, default=None), 'n': len(ms)}
        steps.append({'name': step, 'requests': requests, 'bySize': by_size})
    nfr = []
    for name, code, limit, size, labels in LIMITS:
        ms = per_round(rows, size, lambda r: r['request'] in labels)
        s = (perf.stats([(None, None, None, v) for v in ms]) if ms
             else {'n': 0, 'p50': None, 'p95': None, 'max': None})
        nfr.append({'name': name, 'nfr': code, 'limitMs': limit, 'students': size, **s,
                    'pass': bool(ms) and s['p95'] < limit})
    requests = []
    for label in dict.fromkeys(r['request'] for r in rows):
        requests.append({'name': label, 'bySize': {
            str(z): middle([r['ms'] for r in rows if r['request'] == label and r['students'] == z])
            for z in SIZES}})
    total = {str(z): middle(per_round(rows, z, lambda r: r['whole'])) for z in SIZES}
    return {'meta': meta, 'nfr': nfr, 'steps': steps, 'total': total, 'requests': requests,
            'impact': impact, 'failures': failures, 'database': database}


def number(value):
    """ช่องที่ไม่มีข้อมูล: matplotlib ข้าม nan ไม่วาดเป็นศูนย์"""
    return float('nan') if value is None else value


def ms_text(value):
    return 'ล้มทุกครั้ง' if value is None else report.fmt(value)


def chart_steps(steps, out):
    """ทุกขั้นตามลำดับที่ทำ เส้นละขนาดรายวิชา · สเกล log เพราะขั้นนำเข้าช้ากว่าขั้นอื่นหลายสิบเท่า"""
    fig, ax = plt.subplots(figsize=(9.6, 4.8), layout='constrained')
    for size, color in zip(SIZES, report.SIZE_RAMP):
        report.line(ax, range(len(steps)), [number(s['bySize'][str(size)]['p50']) for s in steps], color,
                    f'{size} คน')
    ax.set_yscale('log')
    report.name_ticks(ax, [s['name'] for s in steps])
    report.tidy(ax)
    ax.set_ylabel('มัธยฐานต่อรอบ (ms, สเกล log)')
    ax.legend(loc='upper left', ncols=3)
    report.save(fig, out, '2-steps.png')


def round_panels(rows):
    """ช่องละขั้น เส้นละขนาด: เห็นว่าขั้นไหนนิ่งหรือแกว่ง"""
    panels = []
    for step in STEPS:
        series = []
        for size, color in zip(SIZES, report.SIZE_RAMP):
            totals = {}
            for r in rows:
                if r['students'] == size and r['step'] == step:
                    totals[r['round']] = totals.get(r['round'], 0) + r['ms']
            series.append((f'{size} คน', color, list(totals), list(totals.values())))
        panels.append((step, series))
    return panels


def write_report(out, owner=report.OWNER, reviewer=report.REVIEWER):
    """กราฟและ report.html จาก summary.json กับ samples.csv"""
    data = json.loads((out / 'summary.json').read_text(encoding='utf-8'))
    with open(out / 'samples.csv', encoding='utf-8-sig', newline='') as f:
        rows = [{**r, 'round': int(r['round']), 'students': int(r['students']), 'ms': float(r['ms'])}
                for r in csv.DictReader(f)]
    m, fmt, table, sizes = data['meta'], report.fmt, report.table, [str(z) for z in SIZES]
    steps, nfr, failed, left = data['steps'], data['nfr'], data['failures'], data['database']
    measured, heads, biggest = [r for r in nfr if r['n']], [f'{z} คน' for z in sizes], sizes[-1]
    share = [(s['name'], s['bySize'][biggest]['p50'] or 0) for s in steps]
    labels = {'clos': 'CLO', 'objectives': 'จุดประสงค์', 'activities': 'กิจกรรม',
              'criteria': 'กิจกรรม–จุดประสงค์', 'students': 'นักศึกษา', 'scores': 'คะแนน',
              'uploadLogs': 'ประวัตินำเข้า', 'remediationPlans': 'แผนพัฒนาผู้เรียน'}
    counts = {z: data['impact'].get(z) or {} for z in sizes}

    sections = []
    if measured:
        report.chart_limits(measured, out)
        sections.append({
            'title': 'เวลาตอบเทียบเกณฑ์', 'img': '1-nfr.png',
            'note': 'ตัวเลขบนจุดคือ p95 · เส้นช่วยเทียบระหว่างรายการ ไม่ได้แสดงลำดับเวลา · '
                    f'วัดรายการละไม่เกิน {max(r["n"] for r in nfr)} ครั้ง p95 จึงเท่ากับครั้งที่ช้าที่สุด',
            'caption': 'p95 ของแต่ละรายการ คิดเป็นร้อยละของเกณฑ์', 'tableCaption': 'เวลาตอบเทียบเกณฑ์',
            'table': table(['รายการ', 'NFR', 'นักศึกษา', 'p50', 'p95', 'เกณฑ์', 'ผล'],
                           [[r['name'], r['nfr'], r['students'], ms_text(r['p50']), ms_text(r['p95']),
                             f'< {fmt(r["limitMs"])}', report.verdict(r['pass'])] for r in nfr])})
    chart_steps(steps, out)
    sections.append({
        'title': 'เวลาของแต่ละขั้น', 'img': '2-steps.png',
        'note': 'เรียงตามลำดับที่ผู้ใช้ทำ รวมทุกคำขอในขั้นเดียวกัน · "ลบทีละรายการ" ลบอย่างละ '
                f'{DELETES} รายการเท่ากันทุกขนาด ที่เหลือหายไปพร้อมรายวิชา',
        'caption': 'มัธยฐานของเวลาแต่ละขั้น แยกตามจำนวนนักศึกษา', 'tableCaption': 'มัธยฐานของเวลาแต่ละขั้น',
        'table': table(['ขั้น', 'คำขอต่อรอบ', *heads],
                       [[s['name'], s['requests'], *(ms_text(s['bySize'][z]['p50']) for z in sizes)]
                        for s in steps]
                       + [['รวมทั้ง workflow', sum(s['requests'] for s in steps),
                           *(ms_text(data['total'][z]) for z in sizes)]])})
    if any(v for _, v in share):
        report.chart_pie(report.top_slices(share), 'ms', out, '3-share.png')
        sections.append({
            'title': 'เวลาหมดไปกับขั้นไหน', 'img': '3-share.png',
            'note': 'คิดจากมัธยฐานของแต่ละขั้นรวมกัน',
            'caption': f'สัดส่วนเวลาของแต่ละขั้น ที่วิชา {biggest} คน'})
    report.chart_panels(round_panels(rows), out, '4-rounds.png', 'รอบที่', 'เวลารวมของขั้น (ms)', cols=5)
    sections.append({
        'title': 'ความสม่ำเสมอในแต่ละรอบ', 'img': '4-rounds.png',
        'note': 'เส้นที่ราบแปลว่าเวลาคงที่ทุกรอบ · แกนตั้งของแต่ละช่องไม่เท่ากัน',
        'caption': 'เวลาของแต่ละรอบ แยกตามขั้นและจำนวนนักศึกษา', 'tableCaption': 'รอบที่เร็วที่สุดและช้าที่สุด',
        'table': table(['ขั้น', *(f'{h} เร็วสุด–ช้าสุด' for h in heads)],
                       [[s['name'], *(f'{v["min"]:,.0f}–{fmt(v["max"])} ({v["n"]} รอบ)' if v['n']
                                      else 'ล้มทุกครั้ง' for v in (s['bySize'][z] for z in sizes))]
                        for s in steps])})
    names = (ROSTER, SCORES, RESULTS, GRADE, DELETE_COURSE)
    report.chart_by_size([{'name': s['name'], 'bySize': {z: number(s['bySize'][z]['p50']) for z in sizes}}
                          for s in steps if s['name'] in names], 'มัธยฐานต่อรอบ (ms)', out, '5-growth.png', cols=5)
    sections.append({
        'title': 'เมื่อจำนวนนักศึกษาเพิ่มขึ้น', 'img': '5-growth.png',
        'note': 'เฉพาะขั้นที่ปริมาณงานขึ้นกับจำนวนนักศึกษา · แกนตั้งของแต่ละช่องไม่เท่ากัน',
        'caption': 'มัธยฐานของเวลาตามจำนวนนักศึกษา', 'tableCaption': 'มัธยฐานต่อหนึ่งคำขอ',
        'table': table(['คำขอ', *heads], [[r['name'], *(ms_text(r['bySize'][z]) for z in sizes)]
                                          for r in data['requests']])})
    if any(counts.values()):
        report.chart_by_size([{'name': label, 'bySize': {z: number(counts[z].get(key)) for z in sizes}}
                              for key, label in labels.items()], 'จำนวนแถว', out, '6-rows.png')
        sections.append({
            'title': 'ข้อมูลในรายวิชาก่อนลบ', 'img': '6-rows.png',
            'note': 'เส้นราบคือข้อมูลที่เท่ากันทุกขนาด เส้นชันคือข้อมูลที่เพิ่มตามจำนวนนักศึกษา · '
                    'หลังลบรายวิชา รอบที่สำเร็จเปิดรายวิชาได้ 404 ทุกรอบ · แกนตั้งของแต่ละช่องไม่เท่ากัน',
            'caption': 'จำนวนแถวต่อรายวิชาก่อนเริ่มลบ', 'tableCaption': 'จำนวนแถวต่อรายวิชาก่อนเริ่มลบ',
            'table': table(['ข้อมูล', *heads],
                           [[label, *(f'{counts[z][key]:,}' if counts[z] else '—' for z in sizes)]
                            for key, label in labels.items()])})
    before, after = left['before'], left['after']
    kept = {'title': 'ข้อมูลที่เหลือหลังจบ workflow',
            'note': 'ระบบไม่มีคำสั่งลบบัญชี มีแค่ระงับการใช้งาน แถวเหล่านี้จึงเหลืออยู่จนสคริปต์ลบให้ · '
                    f'หลังสคริปต์เก็บกวาดเหลือ {sum(after.values()):,} แถว',
            'tableCaption': 'จำนวนแถวก่อนและหลังเก็บกวาด',
            'table': table(['ตาราง', 'หลังจบ workflow', 'หลังเก็บกวาด'],
                           [[k, v, after[k]] for k, v in before.items()])}
    if any(before.values()):
        report.chart_pie(report.top_slices(before.items()), 'แถว', out, '7-left.png')
        kept.update(img='7-left.png', caption='แถวที่เหลือหลังจบ workflow แยกตามตาราง')
    sections.append(kept)
    if failed:
        by_step = {}
        for f in failed:
            by_step[f['step']] = by_step.get(f['step'], 0) + 1
        report.chart_pie(report.top_slices(by_step.items()), 'ครั้ง', out, '8-failures.png')
        sections.append({
            'title': 'ขั้นที่ล้มเหลว', 'img': '8-failures.png', 'note': 'ไม่นำเวลาของขั้นที่ล้มมาคิด',
            'caption': 'จำนวนครั้งที่ล้มเหลวแยกตามขั้น (รวมอุ่นเครื่อง)', 'tableCaption': 'สาเหตุของแต่ละครั้ง',
            'table': table(['รอบ', 'นักศึกษา', 'ขั้น', 'สาเหตุ'],
                           [[f['round'] or 'อุ่นเครื่อง', f['students'], f['step'], f['error']]
                            for f in failed])})

    good, total = sum(r['pass'] for r in nfr), data['total']
    found = report.limit_findings(nfr)
    if all(total[z] for z in sizes):
        found.append('เวลารวมทั้ง workflow: ' + ' · '.join(f'{z} คน {total[z] / 1000:.1f} วินาที' for z in sizes))
    top = max(share, key=lambda s: s[1])
    if top[1]:
        found.append(f'ที่ {biggest} คน ขั้นที่ใช้เวลามากที่สุดคือ {top[0]} {fmt(top[1])}')
    found.append(f'มีขั้นที่ล้มเหลว {len(failed)} ครั้ง' if failed else 'ไม่มีขั้นที่ล้มเหลว')
    report.write_formal({
        'title': 'รายงานผลการทดสอบความเร็วตลอดขั้นตอนการใช้งาน',
        'facts': report.facts(
            m, 'วัดเวลาตอบของ API ตั้งแต่สร้างบัญชีจนลบข้อมูล ที่วิชา ' + ', '.join(sizes) + ' คน',
            ['NFR-01: หน้าที่มีตาราง < 2 วินาที', 'NFR-02: คำนวณผลลัพธ์ < 1 วินาที',
             'NFR-03: นำเข้าคะแนน 500 แถว < 10 วินาที'],
            f'ขนาดละ {m["rounds"]} รอบ ทำขั้นเดียวกันด้วยข้อมูลชุดเดียวกัน '
            f'({CLOS} CLO {ACTIVITIES} กิจกรรม) และสลับขนาดทุกรอบ',
            ['เป็นเวลาของ API เท่านั้น ไม่รวมเวลาที่เบราว์เซอร์วาดหน้า', 'ใช้ข้อมูลสังเคราะห์ ยิงทีละคำขอ'],
            owner, reviewer),
        'summary': report.verdict_slices(good, len(measured) - good, len(nfr) - len(measured)),
        'unit': 'รายการ', 'findings': found,
    }, sections, out)
    perf.say(f'รายงาน: {out / "report.html"}')


# ── รัน ──────────────────────────────────────────────────────────────────

def save_samples(rows, out):
    """เขียนทุกรอบ: ปิดกลางทางก็ยังเหลือข้อมูลดิบ"""
    if not rows:
        return
    with open(out / 'samples.csv', 'w', newline='', encoding='utf-8-sig') as f:
        writer = csv.DictWriter(f, rows[0].keys())
        writer.writeheader()
        writer.writerows({**r, 'ms': f'{r["ms"]:.2f}'} for r in rows)


def clean_up(db_url, run_id):
    """การเชื่อมต่อที่สะดุดชั่วคราวต้องไม่ทิ้งข้อมูลทดสอบไว้ จึงลองลบหลายครั้ง"""
    for attempt in range(1, CLEAN_TRIES + 1):
        try:
            return flow_db(db_url, 'clean', run_id)
        except RuntimeError as err:
            perf.say(f'เก็บกวาดครั้งที่ {attempt} ไม่สำเร็จ: {str(err).strip().splitlines()[-1]}')
            if attempt == CLEAN_TRIES:
                raise
            time.sleep(15)


def measure(db_url, args, out, run_id, rows):
    log_path, admin_email = out / 'server.log', f'flow-{run_id}-admin@flow.cmas.test'
    os.environ['ADMIN_EMAILS'] = admin_email  # เฉพาะเซิร์ฟเวอร์ที่สคริปต์นี้เปิด
    os.environ['JWT_ACCESS_EXPIRES_IN'] = '3h'  # ADMIN ใช้ token เดียวตลอด การวัดอาจเกินอายุปกติ
    impact, failures, in_a_row = {}, [], 0
    plan = [(0, SIZES[0])] + [(r, size) for r in range(1, args.rounds + 1) for size in SIZES]
    with perf.Server(db_url, secrets.token_hex(32), 'test', log_path):
        admin = Session(rows, log_path)
        admin.sign_in(admin_email)
        for n, (round_no, size) in enumerate(plan):
            title = f'รอบ {round_no}/{args.rounds} · {size} คน' if round_no else 'อุ่นเครื่อง (ไม่นับเวลา)'
            mine, broken = [], set()
            admin.rows = mine

            def fail(step, error):
                broken.add(step)
                failures.append({'round': round_no, 'students': size, 'step': step, 'error': error})
                perf.phase(f'{title}: ล้มเหลว {error}')

            try:
                full = workflow(admin, mine, log_path, run_id, n, (round_no, size), fail)
                impact[str(size)] = full if round_no else impact.get(str(size))
                in_a_row = 0
                perf.phase(f'{title}: {sum(r["ms"] for r in mine) / 1000:.1f} วินาที')
            except (RuntimeError, OSError, http.client.HTTPException) as err:
                found = re.match(r'\[(.+?)\]', str(err))
                step = found[1] if found else (mine[-1]['step'] if mine else ACCOUNT)
                fail(step, str(err) or type(err).__name__)
                admin.client.conn.close()  # เปิดใหม่เองในคำขอถัดไป
                in_a_row += 1
            if round_no:
                rows += [{**r, 'whole': not broken} for r in mine if r['step'] not in broken]
                save_samples(rows, out)
            if in_a_row == GIVE_UP:
                perf.say(f'ล้มเหลวติดกัน {GIVE_UP} รอบ จึงหยุดวัด สรุปเท่าที่ได้')
                break
    log_path.unlink()
    return impact, failures


def main():
    ap = argparse.ArgumentParser(description='วัดเวลาตอบของ API ตลอด workflow แล้วสร้างกราฟ')
    ap.add_argument('--db', choices=['env', 'docker'], default='env')
    ap.add_argument('--rounds', type=int, default=5, choices=range(1, MAX_ROUNDS + 1),
                    metavar=f'1-{MAX_ROUNDS}', help='จำนวนรอบต่อขนาด')
    ap.add_argument('--out', type=Path, help='โฟลเดอร์ผล (ค่าเริ่มต้น reports/perf/flow-<เวลา>)')
    ap.add_argument('--clean', action='store_true', help='ลบข้อมูล FLOW-* ที่ค้าง แล้วจบ')
    ap.add_argument('--from', dest='source', type=Path, metavar='โฟลเดอร์',
                    help='สร้างรายงานใหม่จากผลเดิม ไม่ต้องวัด')
    report.add_name_args(ap)
    args = ap.parse_args()
    if args.source:
        write_report(args.source, args.owner, args.reviewer)
        return 0
    if args.clean:
        done = flow_db(perf.env_database_url(), 'clean', 'all')
        perf.say(f'ลบแล้ว: {done["before"]}')
        return 0

    started, run_id, rows = datetime.now(), secrets.token_hex(3), []
    out = (args.out or perf.ROOT / 'reports/perf' / started.strftime('flow-%Y-%m-%d_%H%M%S')).resolve()
    out.mkdir(parents=True, exist_ok=True)
    os.environ.pop('SMTP_URL', None)  # ห้ามส่งอีเมลจริง
    container = f'cmas-flow-{os.getpid()}' if args.db == 'docker' else None
    db_url, database = None, None
    perf.phase(f'เตรียม: build เซิร์ฟเวอร์ และฐานข้อมูล (รหัสรอบ {run_id})')
    try:
        with ThreadPoolExecutor(1) as pool:
            build = pool.submit(perf.run, [perf.tool('npm'), 'run', 'build:server'])
            if container:
                url = perf.start_postgres(container)
                perf.run([perf.tool('npx'), 'prisma', 'migrate', 'deploy',
                          '--schema=database/schema.prisma'],
                         env={**os.environ, 'DATABASE_URL': url, 'DIRECT_URL': url})
            else:
                url = perf.env_database_url()
            rtt = flow_db(url, 'ping')['rttMs']
            build.result()
        db_url = url  # ตั้งแต่ตรงนี้ไปมีการเขียน จึงต้องเก็บกวาด
        impact, failures = measure(db_url, args, out, run_id, rows)
    finally:
        try:
            if db_url:
                perf.phase('ลบข้อมูลทดสอบ')
                database = clean_up(db_url, run_id)
        except RuntimeError as err:
            perf.say(f'เก็บกวาดไม่สำเร็จ ให้รัน: npm run perf:flow -- --clean\n{err}')
        finally:
            if container:
                subprocess.run([perf.tool('docker'), 'rm', '-f', container], capture_output=True)
    if not database:
        return 1
    if not rows:
        perf.say('ไม่มีขั้นใดสำเร็จ จึงสร้างรายงานไม่ได้')
        return 1

    host = re.search(r'@([^:/?]+)', db_url)[1]
    meta = {**perf.run_facts(started, args.db), 'rounds': args.rounds, 'rttMs': rtt}
    if args.db == 'env':
        meta['db'] = f'Supabase ({host})' if 'supabase' in host else 'DATABASE_URL ของเครื่องนี้'
    meta['db'] += f' · ไป–กลับ {rtt:.0f} ms ต่อ query · {args.rounds} รอบต่อขนาด'
    data = summarize(meta, rows, impact, failures, database)
    (out / 'summary.json').write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n',
                                      encoding='utf-8')
    write_report(out, args.owner, args.reviewer)
    failed = [r['name'] for r in data['nfr'] if not r['pass']]
    left = {k: v for k, v in database['after'].items() if v}
    if failures:
        perf.say(f'มีขั้นที่ล้มเหลว {len(failures)} ครั้ง ดูท้ายรายงาน')
    if left:
        perf.say(f'ยังมีข้อมูลค้าง: {left}')
    perf.say('เกินเกณฑ์: ' + ', '.join(failed) if failed else 'ผ่านทุกเกณฑ์')
    return 1 if failed or left or failures else 0


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    sys.stderr.reconfigure(encoding='utf-8')
    sys.exit(main())

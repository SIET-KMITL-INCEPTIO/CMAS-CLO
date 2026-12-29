# -*- coding: utf-8 -*-
"""ตัวรันของ perf-my-tests.py: เตรียมข้อมูล จับเวลา สร้างกราฟ (เคสอยู่ในไฟล์นั้น ไม่ใช่ที่นี่)

คู่มือ: docs/markdown/dev/planning/performance-test.md
"""
import argparse
import csv
import importlib.util
import json
import secrets
import sys
import time
import traceback
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path


def _load(file):
    spec = importlib.util.spec_from_file_location(file.replace('-', '_'),
                                                  Path(__file__).with_name(f'{file}.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


perf, report = _load('perf-test'), _load('perf-report')
SIZES = ('50', '200', '500')  # test/performance/data/seed-perf.ts
TESTS = []


def test(name, limit_ms, students=200):
    """ลงทะเบียนเคส: p95 ที่รายวิชาขนาด `students` คน ต้องต่ำกว่า `limit_ms`"""
    if str(students) not in SIZES:
        raise ValueError(f'{name}: students ต้องเป็น {", ".join(SIZES)}')
    if any(t['name'] == name for t in TESTS):
        raise ValueError(f'มีเคสชื่อ "{name}" แล้ว')

    def register(fn):
        TESTS.append({'name': name, 'limit': limit_ms, 'judged': str(students), 'fn': fn})
        return fn
    return register


class Api:
    """สิ่งที่เคสได้รับ: รหัสของข้อมูลมาตรฐาน และคำสั่งยิง API ที่จับเวลาให้"""

    def __init__(self, client, course, size):
        self._client, self._ms, self._timed = client, 0.0, True
        self.course, self.size = course, size
        self.round = 0  # เพิ่มทุกรอบ ใช้ทำค่าที่ต้องไม่ซ้ำ
        self.clos = self.get(f'/courses/{course}/clos')
        self.students = []
        for page in range(1, -(-size // 200) + 1):
            grid = self.get(f'/courses/{course}/scores?perPage=200&page={page}')
            self.activities = grid['activities']
            self.students += grid['students']

    def _send(self, method, path, body=None):
        raw = None if body is None else json.dumps(body)
        status, ms, data = self._client.send(method, path, raw, raw and 'application/json')
        if not 200 <= status < 300:
            raise RuntimeError(f'{method} {path} ตอบ {status}: {data[:400].decode("utf-8", "replace")}')
        if self._timed:
            self._ms += ms
        try:
            return json.loads(data)['data']
        except (ValueError, KeyError, TypeError):
            return data  # ไฟล์ เช่น .xlsx

    def get(self, path):
        return self._send('GET', path)

    def post(self, path, body=None):
        return self._send('POST', path, body)

    def put(self, path, body=None):
        return self._send('PUT', path, body)

    def patch(self, path, body=None):
        return self._send('PATCH', path, body)

    def delete(self, path):
        return self._send('DELETE', path)

    @contextmanager
    def untimed(self):
        """คำขอข้างในไม่นับเวลา: ใช้เตรียมหรือเก็บกวาดข้อมูล"""
        self._timed = False
        try:
            yield
        finally:
            self._timed = True

    def _measure(self, fn):
        self.round += 1
        self._ms = 0.0
        fn(self)
        if not self._ms:
            raise RuntimeError('เคสนี้ไม่ได้ยิงคำขอที่จับเวลาเลย')
        return self._ms


def _run_case(case, apis, rounds):
    """{ขนาด: [ms, …]}"""
    times = {}
    for size, api in apis.items():
        for _ in range(perf.WARMUP):
            api._measure(case['fn'])
        times[size], started = [], time.perf_counter()
        while len(times[size]) < rounds:
            if (len(times[size]) >= perf.MIN_SAMPLES
                    and time.perf_counter() - started > perf.ENDPOINT_BUDGET_S):
                break
            times[size].append(api._measure(case['fn']))
    return times


def _save(meta, results, out):
    """ผลดิบลง samples.csv และค่าสรุปลง summary.json"""
    rows, by_size = [], []
    for case, times in results:
        stats = perf.stats([(None, None, None, ms) for ms in times[case['judged']]])
        rows.append({'name': case['name'], 'limitMs': case['limit'], 'students': case['judged'], **stats,
                     'pass': stats['p95'] < case['limit']})
        by_size.append({'name': case['name'],
                        'bySize': {s: perf.percentile(ms, 50) for s, ms in times.items()}})
    with open(out / 'samples.csv', 'w', newline='', encoding='utf-8-sig') as f:
        writer = csv.writer(f)
        writer.writerow(['name', 'students', 'ms'])
        writer.writerows((case['name'], size, f'{ms:.2f}') for case, times in results
                         for size, values in times.items() for ms in values)
    (out / 'summary.json').write_text(
        json.dumps({'meta': meta, 'nfr': rows, 'bySize': by_size}, ensure_ascii=False, indent=2) + '\n',
        encoding='utf-8')
    return rows


def write_report(out, owner=report.OWNER, reviewer=report.REVIEWER):
    """กราฟและ report.html จาก summary.json กับ samples.csv"""
    data = json.loads((out / 'summary.json').read_text(encoding='utf-8'))
    with open(out / 'samples.csv', encoding='utf-8-sig', newline='') as f:
        samples = list(csv.DictReader(f))
    rows, by_size, fmt = data['nfr'], data['bySize'], report.fmt
    sizes = list(by_size[0]['bySize'])
    report.chart_limits(rows, out)
    panels = []
    for r in rows:
        ms = [float(s['ms']) for s in samples if s['name'] == r['name'] and s['students'] == r['students']]
        panels.append((r['name'], [(None, report.BLUE, range(1, len(ms) + 1), ms)]))
    report.chart_panels(panels, out, '2-spread.png', 'รอบที่', 'เวลารวมของเคส (ms)')
    report.chart_by_size(by_size, 'มัธยฐาน (ms)', out, '3-size.png')
    good = sum(r['pass'] for r in rows)
    growth = max(by_size, key=lambda r: r['bySize'][sizes[-1]] / r['bySize'][sizes[0]])
    first, last = growth['bySize'][sizes[0]], growth['bySize'][sizes[-1]]
    report.write_formal({
        'title': 'รายงานผลการทดสอบความเร็วของเคสที่ทีมกำหนด',
        'facts': report.facts(
            data['meta'], 'วัดเวลาของงานที่ผู้ใช้ทำบ่อย และดูว่าช้าลงแค่ไหนเมื่อรายวิชาใหญ่ขึ้น',
            'แต่ละเคสกำหนดเกณฑ์ของตัวเองใน perf-my-tests.py (อ้างอิง SRS หรือค่าตั้งต้นของทีม)',
            f'เคสละ {max(r["n"] for r in rows)} รอบต่อขนาดรายวิชา ({", ".join(sizes)} คน) ยิงทีละคำขอ '
            'ตัดสินที่ ' + ', '.join(sorted({r['students'] for r in rows}, key=int)) + ' คน',
            ['เป็นเวลาของ API เท่านั้น ไม่รวมเวลาที่เบราว์เซอร์วาดหน้า', 'ใช้ข้อมูลสังเคราะห์'], owner, reviewer),
        'summary': report.verdict_slices(good, len(rows) - good), 'unit': 'เคส',
        'findings': report.limit_findings(rows, 'เคส') + [
            f'เคสที่ช้าลงมากที่สุดเมื่อนักศึกษาเพิ่มจาก {sizes[0]} เป็น {sizes[-1]} คนคือ {growth["name"]} '
            f'จาก {fmt(first)} เป็น {fmt(last)}'],
    }, [
        {'title': 'เวลาเทียบเกณฑ์', 'img': '1-nfr.png',
         'note': 'ตัวเลขบนจุดคือ p95 · เส้นช่วยเทียบระหว่างเคส ไม่ได้แสดงลำดับเวลา · จุดยิ่งต่ำยิ่งเร็วกว่าเกณฑ์',
         'caption': 'p95 ของแต่ละเคส คิดเป็นร้อยละของเกณฑ์', 'tableCaption': 'เวลาของแต่ละเคสเทียบเกณฑ์',
         'table': report.table(['เคส', 'นักศึกษา', 'จำนวนครั้ง', 'p50', 'p95', 'สูงสุด', 'เกณฑ์', 'ผล'],
                               [[r['name'], r['students'], r['n'], fmt(r['p50']), fmt(r['p95']),
                                 fmt(r['max']), f'< {fmt(r["limitMs"])}', report.verdict(r['pass'])]
                                for r in rows])},
        {'title': 'ความสม่ำเสมอในแต่ละรอบ', 'img': '2-spread.png',
         'note': 'เส้นที่ราบแปลว่าเวลาคงที่ทุกรอบ · แกนตั้งของแต่ละช่องไม่เท่ากัน',
         'caption': 'เวลาของแต่ละรอบ แยกตามเคส'},
        {'title': 'เมื่อรายวิชาใหญ่ขึ้น', 'img': '3-size.png',
         'note': 'เส้นที่ชันขึ้นคือเคสที่จะช้าก่อนเมื่อข้อมูลโต · แกนตั้งของแต่ละช่องไม่เท่ากัน',
         'caption': 'มัธยฐานของเวลาตามจำนวนนักศึกษา', 'tableCaption': 'มัธยฐานตามจำนวนนักศึกษา',
         'table': report.table(['เคส', *(f'{z} คน' for z in sizes)],
                               [[r['name'], *(fmt(r['bySize'][z]) for z in sizes)] for r in by_size])},
    ], out)
    perf.say(f'รายงาน: {out / "report.html"}')


def main():
    sys.stdout.reconfigure(encoding='utf-8')
    sys.stderr.reconfigure(encoding='utf-8')
    ap = argparse.ArgumentParser(description='รันเคสใน perf-my-tests.py แล้วสร้างกราฟ')
    ap.add_argument('--only', metavar='คำ', help='รันเฉพาะเคสที่ชื่อมีคำนี้')
    ap.add_argument('--rounds', type=int, default=20, help='จำนวนรอบต่อเคสต่อขนาดรายวิชา')
    ap.add_argument('--db', choices=['docker', 'env'], default='docker')
    ap.add_argument('--connections', type=int, metavar='N', help='แทน connection_limit')
    ap.add_argument('--from', dest='source', type=Path, metavar='โฟลเดอร์',
                    help='สร้างรายงานใหม่จากผลเดิม ไม่ต้องวัด')
    report.add_name_args(ap)
    args = ap.parse_args()
    if args.source:
        write_report(args.source, args.owner, args.reviewer)
        return
    if args.rounds < 1:
        ap.error('--rounds ต้องมากกว่า 0')
    cases = [t for t in TESTS if not args.only or args.only in t['name']]
    if not cases:
        ap.error('ไม่มีเคสให้รัน · มีอยู่: ' + ', '.join(t['name'] for t in TESTS))

    started = datetime.now()
    out = perf.ROOT / 'reports/perf' / f'my-{started:%Y-%m-%d_%H%M%S}'
    out.mkdir(parents=True)
    secret, results, broken = secrets.token_hex(32), [], []
    perf.phase('เตรียม: build เซิร์ฟเวอร์ และข้อมูลมาตรฐาน')
    with perf.prepared_database(args.db, args.connections) as (db_url, data):
        with perf.Server(db_url, secret, 'test', out / 'server.log'):
            client = perf.Client(perf.access_token(data['userId'], secret))
            apis = {s: Api(client, data['courses'][s], int(s)) for s in SIZES}
            perf.phase(f'วัด {len(cases)} เคส')
            for case in cases:
                try:
                    times = _run_case(case, apis, args.rounds)
                except Exception as error:  # โค้ดของเคส: พังได้ทุกแบบ และเคสอื่นต้องได้รันต่อ
                    line = next((f.lineno for f in reversed(traceback.extract_tb(error.__traceback__))
                                 if f.filename == case['fn'].__code__.co_filename), '?')
                    perf.say(f'  ✕ {case["name"]} (บรรทัด {line}) {type(error).__name__}: {error}')
                    broken.append(case['name'])
                    continue
                results.append((case, times))
                perf.say(f'  {case["name"]}: ' + ' · '.join(
                    f'{s} คน = {perf.percentile(ms, 50):.0f} ms' for s, ms in times.items()))
    (out / 'server.log').unlink()

    slow = []
    if results:
        rows = _save(perf.run_facts(started, args.db, args.connections), results, out)
        write_report(out, args.owner, args.reviewer)
        slow = [r['name'] for r in rows if not r['pass']]
    else:
        out.rmdir()
    if slow:
        perf.say('ช้ากว่าเกณฑ์: ' + ', '.join(slow))
    if broken:
        perf.say('รันไม่สำเร็จ: ' + ', '.join(broken))
    if not slow and not broken:
        perf.say('ผ่านทุกเกณฑ์')
    sys.exit(1 if slow or broken else 0)

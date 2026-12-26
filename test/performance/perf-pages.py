# -*- coding: utf-8 -*-
"""วัดเวลาเปิดหน้าในเบราว์เซอร์จริง: เปิดครั้งแรก (cache ว่าง) เทียบกับรีโหลด

    npm run perf:pages                  # Postgres ชั่วคราวใน Docker
    npm run perf:pages -- --db env      # ฐานข้อมูลใน DATABASE_URL หรือ app/server/.env

ใช้ Chrome ที่ติดตั้งในเครื่อง กับ production build ของหน้าเว็บ · รายวิชา 200 คน
คู่มือ: docs/markdown/dev/planning/performance-test.md
"""
import argparse
import csv
import importlib.util
import json
import os
import secrets
import subprocess
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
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
PORT = 5190
CLIENT = f'http://localhost:{PORT}'
DIST = 'node_modules/.perf-dist'  # ใต้ app/client · git และ linter ข้าม
LIMIT_MS = 2000  # NFR-01


def build_client():
    perf.run([perf.tool('npm'), 'exec', '-w', 'app/client', '--', 'vite', 'build',
              '--outDir', DIST, '--emptyOutDir'],
             env={**os.environ, 'VITE_API_URL': f'http://localhost:{perf.PORT}',
                  'VITE_GOOGLE_CLIENT_ID': ''})


@contextmanager
def preview():
    proc = subprocess.Popen(
        [perf.tool('node'), str(perf.ROOT / 'node_modules/vite/bin/vite.js'), 'preview',
         '--port', str(PORT), '--strictPort', '--outDir', DIST],
        cwd=perf.ROOT / 'app/client', stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        for _ in range(120):
            if proc.poll() is not None:
                raise RuntimeError(f'vite preview ไม่ขึ้น (พอร์ต {PORT} ถูกใช้อยู่?)')
            try:
                urllib.request.urlopen(CLIENT, timeout=2)
                break
            except OSError:
                time.sleep(0.25)
        yield
    finally:
        proc.kill()
        proc.wait()


def passes(row):
    return max(row['first']['p95'], row['reload']['p95']) < LIMIT_MS


def chart(rows, out):
    plt = report.plt
    fig, ax = plt.subplots(figsize=(9, 0.62 * len(rows) + 1), layout='constrained')
    for offset, key, label, color in ((-0.19, 'first', 'เปิดครั้งแรก', report.BLUE),
                                      (0.19, 'reload', 'รีโหลด', report.ORANGE)):
        ys = [y + offset for y in range(len(rows))]
        values = [r[key]['p50'] for r in rows]
        ax.barh(ys, values, height=0.34, color=color, label=label)
        for y, v in zip(ys, values):
            ax.text(v, y, f' {v:,.0f}', va='center', fontsize=8.5)
    right = max(LIMIT_MS, *(r[k]['p50'] for r in rows for k in ('first', 'reload'))) * 1.12
    ax.axvline(LIMIT_MS, color=report.MUTED, lw=1.5, ls=(0, (6, 4)))
    ax.text(LIMIT_MS, -0.6, 'เกณฑ์ 2 วินาที', color=report.MUTED, ha='center', va='bottom')
    ax.set_yticks(range(len(rows)), [r['name'] for r in rows])
    ax.set(xlim=(0, right), ylim=(len(rows) - 0.5, -0.6),
           xlabel='มัธยฐานจนข้อมูลขึ้นจอ (ms)')
    ax.xaxis.set_major_formatter(lambda v, _: f'{v:,.0f}')
    ax.grid(axis='x')
    ax.tick_params(length=0)
    ax.legend(loc='lower right', bbox_to_anchor=(1, 1.02), ncols=2)
    report.save(fig, out, '1-pages.png')


def main():
    ap = argparse.ArgumentParser(description='วัดเวลาเปิดหน้าครั้งแรกเทียบกับรีโหลด')
    ap.add_argument('--rounds', type=int, default=5, help='จำนวนรอบต่อหน้า')
    ap.add_argument('--db', choices=['docker', 'env'], default='docker')
    args = ap.parse_args()
    if args.rounds < 1:
        ap.error('--rounds ต้องมากกว่า 0')

    started = datetime.now()
    out = perf.ROOT / 'reports/perf' / f'pages-{started:%Y-%m-%d_%H%M%S}'
    out.mkdir(parents=True)
    secret = secrets.token_hex(32)
    os.environ.update(CORS_ORIGIN=CLIENT, AUTH_REFRESH_LIMIT_MAX='1000000')
    perf.phase('เตรียม: build หน้าเว็บ เซิร์ฟเวอร์ และข้อมูลมาตรฐาน')
    with ThreadPoolExecutor(1) as pool:
        client_build = pool.submit(build_client)
        with perf.prepared_database(args.db) as (db_url, data):
            client_build.result()
            with perf.Server(db_url, secret, 'test', out / 'server.log'), preview():
                perf.phase('วัดในเบราว์เซอร์')
                done = subprocess.run(
                    [perf.tool('node'), 'test/performance/perf-pages.mjs'], cwd=perf.ROOT,
                    stdout=subprocess.PIPE, text=True, encoding='utf-8', check=True,
                    env={**os.environ, 'DATABASE_URL': db_url, 'JWT_SECRET': secret,
                         'PERF_CLIENT': CLIENT, 'PERF_USER': data['userId'],
                         'PERF_COURSE': data['courses']['200'], 'PERF_ROUNDS': str(args.rounds)})
    (out / 'server.log').unlink()

    results = json.loads(done.stdout.strip().splitlines()[-1])
    good = [r for r in results if 'error' not in r]
    broken = [r['name'] for r in results if 'error' in r]
    rows = [{'name': r['name'],
             **{k: {**perf.stats([('', '', 1, s['ms']) for s in r[k]]),
                    **{x: perf.percentile([s[x] for s in r[k]], 50) for x in ('kb', 'apiEnd', 'busy')}}
                for k in ('first', 'reload')}} for r in good]
    if not rows:
        sys.exit('ไม่มีหน้าที่วัดสำเร็จ')
    meta = perf.run_facts(started, args.db)
    (out / 'summary.json').write_text(
        json.dumps({'meta': meta, 'pages': rows}, ensure_ascii=False, indent=2) + '\n',
        encoding='utf-8')
    with open(out / 'samples.csv', 'w', newline='', encoding='utf-8-sig') as f:
        writer = csv.writer(f)
        writer.writerow(['page', 'mode', 'ms', 'api_end_ms', 'busy_ms', 'kb'])
        writer.writerows((r['name'], k, f'{s["ms"]:.0f}', f'{s["apiEnd"]:.0f}', f'{s["busy"]:.0f}',
                          f'{s["kb"]:.1f}')
                         for r in good for k in ('first', 'reload') for s in r[k])
    chart(rows, out)
    fmt = report.fmt
    parts = report.table(
        ['หน้า', 'โหมด', 'ข้อมูลขึ้นจอ', 'API ตอบครบเมื่อ', 'เบราว์เซอร์ติดงาน'],
        [[r['name'], label, fmt(r[k]['p50']), fmt(r[k]['apiEnd']), fmt(r[k]['busy'])]
         for r in rows for k, label in (('first', 'ครั้งแรก'), ('reload', 'รีโหลด'))])
    report.write_page(meta, [(
        'เปิดครั้งแรกเทียบกับรีโหลด', '1-pages.png',
        f'รายวิชา 200 คน · หน้าละ {args.rounds} รอบ · หน้าเว็บอยู่เครื่องเดียวกับเบราว์เซอร์ '
        'จึงไม่รวมเวลาดาวน์โหลดผ่านอินเทอร์เน็ต',
        report.table(['หน้า', 'ครั้งแรก p50', 'ครั้งแรก สูงสุด', 'ดาวน์โหลด', 'รีโหลด p50',
                      'รีโหลด สูงสุด', 'ดาวน์โหลด', 'ผล'],
                     [[r['name'], fmt(r['first']['p50']), fmt(r['first']['max']),
                       f'{r["first"]["kb"]:,.0f} KB', fmt(r['reload']['p50']),
                       fmt(r['reload']['max']), f'{r["reload"]["kb"]:,.0f} KB',
                       report.verdict(passes(r))] for r in rows]) + '<p>เวลาหมดไปกับอะไร</p>' + parts)], out)
    for r in rows:
        perf.say(f'  {r["name"]}: ครั้งแรก {r["first"]["p50"]:.0f} ms ({r["first"]["kb"]:.0f} KB) · '
                 f'รีโหลด {r["reload"]["p50"]:.0f} ms ({r["reload"]["kb"]:.0f} KB) · '
                 f'API ครบที่ {r["first"]["apiEnd"]:.0f}/{r["reload"]["apiEnd"]:.0f} ms · '
                 f'ติดงาน {r["first"]["busy"]:.0f}/{r["reload"]["busy"]:.0f} ms')
    perf.say(f'รายงาน: {out / "report.html"}')
    if broken:
        perf.say('วัดไม่สำเร็จ: ' + ', '.join(broken))
    return 1 if broken or not all(map(passes, rows)) else 0


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    sys.stderr.reconfigure(encoding='utf-8')
    sys.exit(main())

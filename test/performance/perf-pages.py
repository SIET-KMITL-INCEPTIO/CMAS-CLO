# -*- coding: utf-8 -*-
"""วัดเวลาเปิดหน้าในเบราว์เซอร์จริง: เปิดครั้งแรก (cache ว่าง) เทียบกับรีโหลด

    npm run perf:pages                  # Postgres ชั่วคราวใน Docker
    npm run perf:pages -- --db env      # ฐานข้อมูลใน DATABASE_URL หรือ app/server/.env
    npm run perf:pages -- --from reports/perf/pages-<เวลา>   # สร้างรายงานใหม่จากผลเดิม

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
THAI_MONTHS = ('มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน', 'กรกฎาคม',
               'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม')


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


MODES = (('first', 'เปิดครั้งแรก', report.BLUE), ('reload', 'รีโหลด', report.ORANGE))
STAGES = (('p50', 'ข้อมูลขึ้นจอ', report.BLUE), ('apiEnd', 'API ตอบครบ', report.ORANGE),
          ('busy', 'เบราว์เซอร์ติดงาน', report.VIOLET))


def passes(row):
    return max(row['first']['p95'], row['reload']['p95']) < LIMIT_MS


def line(ax, xs, ys, color, label):
    ax.plot(xs, ys, color=color, lw=2, marker='o', ms=7, mec='white', mew=1.5, label=label, zorder=3,
            clip_on=False)


def tidy(ax):
    ax.yaxis.set_major_formatter(lambda v, _: f'{v:,.0f}')
    ax.grid(axis='y')
    ax.tick_params(length=0)


def limit_line(ax, x, **text):
    ax.axhline(LIMIT_MS, color=report.MUTED, lw=1.5, ls=(0, (6, 4)), zorder=2)
    if text:
        ax.text(x, LIMIT_MS, 'เกณฑ์ 2 วินาที', color=report.MUTED, va='bottom', **text)


def short(name):
    """ชื่อหน้าบนแกนนอน: วงเล็บลงบรรทัดใหม่"""
    return name.replace(' (', '\n(').replace(' / ', ' /\n')


def chart_pages(rows, out):
    fig, ax = report.plt.subplots(figsize=(9.6, 4.6), layout='constrained')
    xs = range(len(rows))
    for key, label, color in MODES:
        line(ax, xs, [r[key]['p50'] for r in rows], color, label)
    top = max(LIMIT_MS, *(r[k]['p50'] for r in rows for k, *_ in MODES))
    for x, r in enumerate(rows):
        a, b = r['first']['p50'], r['reload']['p50']
        # ตัวที่ต่ำกว่าอยู่ใต้จุด เว้นแต่จะทับแกน
        for v, up in ((a, a >= b or a < top * 0.1), (b, b > a or b < top * 0.1)):
            ax.annotate(f'{v:,.0f}', (x, v), xytext=(0, 9 if up else -9), textcoords='offset points',
                        ha='center', va='bottom' if up else 'top', fontsize=9, zorder=4,
                        bbox={'facecolor': 'white', 'edgecolor': 'none', 'pad': 0.8})
    limit_line(ax, len(rows) - 0.6, ha='right')
    ax.set(ylim=(0, top * 1.18), xlim=(-0.5, len(rows) - 0.5), ylabel='มัธยฐานจนข้อมูลขึ้นจอ (ms)')
    ax.set_xticks(xs, [short(r['name']) for r in rows], fontsize=9)
    tidy(ax)
    ax.legend(loc='upper left', ncols=2)
    report.save(fig, out, '1-pages.png')


def chart_rounds(rows, samples, out):
    cols = 4
    lines = -(-len(rows) // cols)
    fig, axes = report.plt.subplots(lines, cols, figsize=(9.6, 2.5 * lines + 0.4), sharex=True, sharey=True,
                                    squeeze=False, layout='constrained')
    top = max(LIMIT_MS, *(s['ms'] for s in samples)) * 1.12
    for ax, r in zip(axes.flat, rows):
        for key, label, color in MODES:
            ys = [s['ms'] for s in samples if s['page'] == r['name'] and s['mode'] == key]
            ax.plot(range(1, len(ys) + 1), ys, color=color, lw=1.8, marker='o', ms=4, label=label)
        limit_line(ax, 0)
        ax.set(ylim=(0, top))
        ax.set_title(r['name'], fontsize=9.5)
        ax.xaxis.get_major_locator().set_params(integer=True)
        tidy(ax)
    for ax in axes.flat[len(rows):]:
        ax.set_visible(False)
    fig.supxlabel('รอบที่', color=report.MUTED, fontsize=10)
    fig.supylabel('เวลาจนข้อมูลขึ้นจอ (ms)', color=report.MUTED, fontsize=10)
    fig.legend(*axes[0, 0].get_legend_handles_labels(), loc='outside upper right', ncols=2)
    report.save(fig, out, '2-rounds.png')


def chart_stages(rows, out):
    fig, axes = report.plt.subplots(2, 1, figsize=(9.6, 6.2), sharex=True, sharey=True, layout='constrained')
    top = max(r[mode][key] for r in rows for mode, *_ in MODES for key, *_ in STAGES)
    for ax, (mode, title, _) in zip(axes, MODES):
        for key, label, color in STAGES:
            line(ax, range(len(rows)), [r[mode][key] for r in rows], color, label)
        ax.set_title(title)
        ax.set(ylim=(0, top * 1.08), xlim=(-0.5, len(rows) - 0.5), ylabel='มัธยฐาน (ms)')
        tidy(ax)
    axes[1].set_xticks(range(len(rows)), [short(r['name']) for r in rows], fontsize=9)
    fig.legend(*axes[0].get_legend_handles_labels(), loc='outside upper right', ncols=3)
    report.save(fig, out, '3-stages.png')


def findings(rows, rounds):
    """ข้อความสรุป คิดจากตัวเลขของรอบนี้ทั้งหมด"""
    fmt = report.fmt
    good = [r for r in rows if passes(r)]
    slow = {k: max(rows, key=lambda r: r[k]['p50']) for k, *_ in MODES}
    out = [f'{len(good)} จาก {len(rows)} หน้าใช้เวลาต่ำกว่า 2 วินาที ทั้งเปิดครั้งแรกและรีโหลด (ตัดสินด้วย p95)']
    for r in rows:
        if not passes(r):
            out.append(f'{r["name"]} เกินเกณฑ์: p95 ครั้งแรก {fmt(r["first"]["p95"])} · '
                       f'รีโหลด {fmt(r["reload"]["p95"])}')
    out += [f'หน้าที่ช้าที่สุดเมื่อ{label}คือ {slow[k]["name"]} มัธยฐาน {fmt(slow[k][k]["p50"])}'
            for k, label, _ in MODES]
    faster = [r for r in rows if r['reload']['p50'] < r['first']['p50']]
    saved = perf.percentile([1 - r['reload']['p50'] / r['first']['p50'] for r in rows], 50)
    out.append(f'รีโหลดเร็วกว่าเปิดครั้งแรก {len(faster)} จาก {len(rows)} หน้า'
               + (f' ค่ากลางเร็วขึ้น {saved:.0%}' if saved > 0 else ''))
    busy = max(rows, key=lambda r: r['first']['busy'])
    out.append(f'เบราว์เซอร์ติดงานนานที่สุดที่หน้า {busy["name"]} มัธยฐาน {fmt(busy["first"]["busy"])} เมื่อเปิดครั้งแรก')
    if rounds < 5:
        out.append(f'วัดเพียง {rounds} รอบ ใช้ดูแนวโน้มเท่านั้น ยังไม่พอสำหรับสรุปผล')
    return out


def write_report(out, owner, reviewer):
    """กราฟและ report.html จาก summary.json กับ samples.csv ของรอบที่วัดไว้"""
    data = json.loads((out / 'summary.json').read_text(encoding='utf-8'))
    with open(out / 'samples.csv', encoding='utf-8-sig', newline='') as f:
        samples = [{**s, 'ms': float(s['ms'])} for s in csv.DictReader(f)]
    meta, rows, broken = data['meta'], data['pages'], data.get('broken', [])
    rounds = rows[0]['first']['n']
    fmt, table = report.fmt, report.table
    chart_pages(rows, out)
    chart_rounds(rows, samples, out)
    chart_stages(rows, out)
    good = sum(map(passes, rows))
    when = datetime.fromisoformat(meta['startedAt'])
    report.write_formal({
        'title': 'รายงานผลการทดสอบความเร็วในการเปิดหน้าเว็บ',
        'subtitle': 'ระบบติดตามและประเมินผลลัพธ์การเรียนรู้ที่คาดหวังระดับรายวิชา (CMAS)',
        'facts': [
            ('วันที่ทดสอบ', f'{when.day} {THAI_MONTHS[when.month - 1]} {when.year + 543} เวลา {when:%H:%M} น.'),
            ('ผู้จัดทำ', owner), ('ผู้ตรวจสอบ', reviewer),
            ('วัตถุประสงค์', 'วัดเวลาตั้งแต่เริ่มเปิดหน้าจนข้อมูลขึ้นจอ เทียบเปิดครั้งแรก (cache ว่าง) กับรีโหลด'),
            ('เกณฑ์', 'NFR-01: หน้าที่มีตารางแสดงผลใน < 2 วินาที ที่ 1 วิชา 200 นักศึกษา 20 กิจกรรม '
                      '· รายงานนี้ใช้เกณฑ์เดียวกันกับทุกหน้า'),
            ('รุ่นที่ทดสอบ', report.commit_of(meta)),
            ('สภาพแวดล้อม', [f'ฐานข้อมูล: {meta["db"]}', f'เครื่อง: {meta["machine"]}',
                              'Google Chrome กับหน้าเว็บที่ build สำหรับใช้งานจริง']),
            ('วิธีวัด', f'หน้าละ {rounds} รอบ แต่ละรอบเปิดครั้งแรก 1 ครั้งแล้วรีโหลด 1 ครั้ง ด้วยข้อมูลสังเคราะห์'),
            ('ข้อจำกัด', ['หน้าเว็บและเซิร์ฟเวอร์อยู่เครื่องเดียวกับเบราว์เซอร์ จึงไม่รวมเวลาส่งข้อมูลผ่านอินเทอร์เน็ต',
                           'วัดทีละหน้า ไม่มีผู้ใช้อื่นใช้งานพร้อมกัน']),
        ],
        'summary': [('ผ่านเกณฑ์', good), ('ไม่ผ่านเกณฑ์', len(rows) - good),
                    ('วัดไม่สำเร็จ', len(broken)), ('รวม (หน้า)', len(rows) + len(broken))],
        'findings': findings(rows, rounds) + [f'วัดไม่สำเร็จ: {name}' for name in broken],
    }, [
        {'title': 'เวลาเปิดหน้าเทียบเกณฑ์', 'img': '1-pages.png',
         'note': 'แต่ละจุดคือมัธยฐานของหนึ่งหน้า เส้นช่วยเทียบเปิดครั้งแรกกับรีโหลด ไม่ได้แสดงลำดับเวลา',
         'caption': 'มัธยฐานเวลาเปิดหน้า เปิดครั้งแรกเทียบกับรีโหลด',
         'tableCaption': 'เวลาเปิดหน้าและขนาดข้อมูลที่ดาวน์โหลด',
         'table': table(['หน้า', 'ครั้งแรก p50', 'p95', 'ดาวน์โหลด', 'รีโหลด p50', 'p95', 'ดาวน์โหลด', 'ผล'],
                        [[r['name'], fmt(r['first']['p50']), fmt(r['first']['p95']),
                          f'{r["first"]["kb"]:,.0f} KB', fmt(r['reload']['p50']), fmt(r['reload']['p95']),
                          f'{r["reload"]["kb"]:,.0f} KB', report.verdict(passes(r))] for r in rows])},
        {'title': 'ความสม่ำเสมอในแต่ละรอบ', 'img': '2-rounds.png',
         'note': 'เส้นที่ราบแปลว่าเวลาคงที่ทุกรอบ เส้นประคือเกณฑ์ 2 วินาที',
         'caption': 'เวลาเปิดหน้าของแต่ละรอบ แยกตามหน้า',
         'tableCaption': 'รอบที่เร็วที่สุดและช้าที่สุด',
         'table': table(['หน้า', 'ครั้งแรก ต่ำสุด', 'สูงสุด', 'รีโหลด ต่ำสุด', 'สูงสุด'],
                        [[r['name'], *(fmt(pick([s['ms'] for s in samples
                                                 if s['page'] == r['name'] and s['mode'] == k]))
                                       for k, *_ in MODES for pick in (min, max))] for r in rows])},
        {'title': 'เวลาที่ใช้ในแต่ละส่วน', 'img': '3-stages.png',
         'note': 'ถ้าเส้นข้อมูลขึ้นจออยู่เหนือเส้น API มาก เวลาส่วนใหญ่อยู่ที่เบราว์เซอร์ '
                 'ติดงานคือช่วงที่เบราว์เซอร์ประมวลผลต่อเนื่องเกิน 50 ms',
         'caption': 'มัธยฐานของแต่ละส่วน เปิดครั้งแรกและรีโหลด',
         'tableCaption': 'มัธยฐานของแต่ละส่วน',
         'table': table(['หน้า', 'โหมด', *(label for _, label, _ in STAGES)],
                        [[r['name'], label, *(fmt(r[k][stage]) for stage, *_ in STAGES)]
                         for r in rows for k, label, _ in MODES])},
    ], out)
    perf.say(f'รายงาน: {out / "report.html"}')
    return rows, broken


def main():
    ap = argparse.ArgumentParser(description='วัดเวลาเปิดหน้าครั้งแรกเทียบกับรีโหลด')
    ap.add_argument('--rounds', type=int, default=5, help='จำนวนรอบต่อหน้า')
    ap.add_argument('--db', choices=['docker', 'env'], default='docker')
    ap.add_argument('--owner', default='ทีมพัฒนา CMAS', help='ชื่อผู้จัดทำบนหัวรายงาน')
    ap.add_argument('--reviewer', default='ยังไม่ระบุ', help='ชื่อผู้ตรวจสอบบนหัวรายงาน')
    ap.add_argument('--from', dest='source', type=Path, metavar='โฟลเดอร์',
                    help='สร้างรายงานใหม่จากผลเดิม ไม่ต้องวัด')
    args = ap.parse_args()
    if args.source:
        write_report(args.source, args.owner, args.reviewer)
        return 0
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
        json.dumps({'meta': meta, 'pages': rows, 'broken': broken}, ensure_ascii=False, indent=2) + '\n',
        encoding='utf-8')
    with open(out / 'samples.csv', 'w', newline='', encoding='utf-8-sig') as f:
        writer = csv.writer(f)
        writer.writerow(['page', 'mode', 'ms', 'api_end_ms', 'busy_ms', 'kb'])
        writer.writerows((r['name'], k, f'{s["ms"]:.0f}', f'{s["apiEnd"]:.0f}', f'{s["busy"]:.0f}',
                          f'{s["kb"]:.1f}')
                         for r in good for k in ('first', 'reload') for s in r[k])
    write_report(out, args.owner, args.reviewer)
    for r in rows:
        perf.say(f'  {r["name"]}: ครั้งแรก {r["first"]["p50"]:.0f} ms ({r["first"]["kb"]:.0f} KB) · '
                 f'รีโหลด {r["reload"]["p50"]:.0f} ms ({r["reload"]["kb"]:.0f} KB) · '
                 f'API ครบที่ {r["first"]["apiEnd"]:.0f}/{r["reload"]["apiEnd"]:.0f} ms · '
                 f'ติดงาน {r["first"]["busy"]:.0f}/{r["reload"]["busy"]:.0f} ms')
    if broken:
        perf.say('วัดไม่สำเร็จ: ' + ', '.join(broken))
    return 1 if broken or not all(map(passes, rows)) else 0


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    sys.stderr.reconfigure(encoding='utf-8')
    sys.exit(main())

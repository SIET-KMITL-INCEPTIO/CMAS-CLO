# -*- coding: utf-8 -*-
"""สร้างกราฟ PNG และ report.html จากผลของ perf-test.py (ไม่ต้องวัดใหม่)

    python test/performance/perf-report.py reports/perf/<เวลา>
"""
import base64
import csv
import html
import json
import sys
from pathlib import Path

import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt  # noqa: E402
from matplotlib.font_manager import fontManager  # noqa: E402

BLUE, ORANGE, VIOLET, RED = '#257de0', '#f47230', '#7a4fc0', '#dc3c3d'
SIZE_RAMP = ['#84b9f3', '#338ced', '#1757ac']  # น้อย → มาก
INK, MUTED, GRID, AXIS = '#191919', '#666666', '#e7e7e7', '#c2c2c2'

# ฟอนต์ไทยของ Windows / Linux / macOS เฉพาะที่เครื่องนี้มี
INSTALLED = {f.name for f in fontManager.ttflist}
FONTS = [f for f in ('Leelawadee UI', 'Tahoma', 'Noto Sans Thai', 'Thonburi') if f in INSTALLED]

plt.rcParams.update({
    'font.family': [*FONTS, 'DejaVu Sans'],
    'font.size': 10, 'text.color': INK, 'axes.labelcolor': MUTED, 'axes.edgecolor': AXIS,
    'xtick.color': MUTED, 'ytick.color': MUTED, 'axes.spines.top': False,
    'axes.spines.right': False, 'axes.axisbelow': True, 'grid.color': GRID, 'grid.linewidth': 0.8,
    'axes.titlesize': 11, 'axes.titleweight': 'bold', 'axes.titlelocation': 'left',
    'legend.frameon': False, 'legend.labelcolor': MUTED, 'savefig.dpi': 160,
})


def save(fig, out, name):
    fig.savefig(out / name, facecolor='white', bbox_inches='tight', pad_inches=0.2)
    plt.close(fig)


def fmt(ms):
    return f'{ms:,.0f} ms' if ms >= 10 else f'{ms:.1f} ms'


def chart_nfr(data, out):
    codes = list(dict.fromkeys(r['nfr'] for r in data['nfr']))
    groups = [[r for r in data['nfr'] if r['nfr'] == c] for c in codes]
    heights = [len(g) + 0.9 for g in groups]
    fig, axes = plt.subplots(len(groups), 1, figsize=(9, 0.56 * sum(heights) + 0.3), squeeze=False,
                             layout='constrained', height_ratios=heights)
    for ax, code, rows in zip(axes[:, 0], codes, groups):
        limit = rows[0]['limitMs']
        ax.barh([r['name'] for r in rows], [r['p95'] for r in rows], height=0.5,
                color=[BLUE if r['pass'] else RED for r in rows], zorder=2)
        right = max(limit, *(r['p95'] for r in rows)) * 1.18
        for y, r in enumerate(rows):
            ax.text(r['p95'] + right * 0.008, y, fmt(r['p95']) + ('' if r['pass'] else ' ✕ ไม่ผ่าน'),
                    va='center', bbox={'facecolor': 'white', 'edgecolor': 'none', 'pad': 1}, zorder=4)
        ax.axvline(limit, color=MUTED, lw=1.5, ls=(0, (6, 4)), zorder=3)
        # เหนือกรอบ: ไม่ชนแท่งที่ยาวเกินเกณฑ์
        ax.text(limit, -0.65, f'เกณฑ์ {limit / 1000:g} วินาที', color=MUTED, ha='center', va='bottom')
        ax.set(xlim=(0, right), ylim=(len(rows) - 0.4, -0.6), title=code)
        ax.xaxis.set_major_formatter(lambda v, _: f'{v:,.0f}')
        ax.grid(axis='x')
        ax.tick_params(length=0)
    axes[-1, 0].set_xlabel('p95 ของเวลาตอบ (ms)')
    save(fig, out, '1-nfr.png')


def chart_spread(data, samples, out):
    rows = [r for r in data['nfr'] if r['nfr'] != 'NFR-03']
    fig, ax = plt.subplots(figsize=(9, 0.5 * len(rows) + 0.9), layout='constrained')
    for y, r in enumerate(rows):
        ms = [float(s['ms']) for s in samples if s['phase'] == 'single' and s['name'] == r['name']]
        # กระจายแนวตั้งแบบคงที่ ให้จุดที่ค่าใกล้กันไม่ทับกัน
        ax.scatter(ms, [y + ((i * 7) % 11 - 5) * 0.045 for i in range(len(ms))], s=30, color=BLUE,
                   alpha=0.45, linewidths=0, label='วัดหนึ่งครั้ง' if y == 0 else None)
        ax.plot([r['p50']] * 2, [y - 0.34, y + 0.34], color=INK, lw=2,
                label='มัธยฐาน' if y == 0 else None)
    ax.set_yticks(range(len(rows)), [r['name'] for r in rows])
    ax.set(xlim=(0, None), ylim=(len(rows) - 0.5, -0.5), xlabel='เวลาตอบ (ms)')
    ax.grid(axis='x')
    ax.tick_params(length=0)
    ax.legend(loc='lower right', bbox_to_anchor=(1, 1), ncols=2)
    save(fig, out, '2-spread.png')


def chart_load(data, out):
    users = [s['users'] for s in data['load']]
    fig, (left, right) = plt.subplots(1, 2, figsize=(9, 3.8), layout='constrained')
    for key, color in (('p95', ORANGE), ('p50', BLUE)):
        values = [s[key] for s in data['load']]
        left.plot(users, values, color=color, lw=2, marker='o', ms=7, mec='white', mew=1.5, label=key)
        left.annotate(fmt(values[-1]), (users[-1], values[-1]), xytext=(8, 0),
                      textcoords='offset points', va='center')
    left.legend(loc='upper left')
    rates = [s['reqPerSec'] for s in data['load']]
    right.plot(users, rates, color=BLUE, lw=2, marker='o', ms=7, mec='white', mew=1.5)
    right.annotate(f'{rates[-1]:,.0f}', (users[-1], rates[-1]), xytext=(8, 0),
                   textcoords='offset points', va='center')
    left.set_title('เวลาตอบ (ms)')
    right.set_title('คำขอที่สำเร็จต่อวินาที')
    for ax in (left, right):
        ax.set(xlim=(0, users[-1] * 1.18), ylim=(0, None), xlabel='ผู้ใช้พร้อมกัน')
        ax.set_xticks(users)
        ax.yaxis.set_major_formatter(lambda v, _: f'{v:,.0f}')
        ax.grid(axis='y')
        ax.tick_params(length=0)
    save(fig, out, '3-load.png')


def chart_by_size(rows, xlabel, out, name):
    """แท่งต่อขนาดรายวิชา · rows = [{name, bySize: {'50': ค่า, …}, pass}]"""
    sizes = list(rows[0]['bySize'])
    fig, ax = plt.subplots(figsize=(9, 0.6 * len(rows) + 0.9), layout='constrained')
    for i, (size, color) in enumerate(zip(sizes, SIZE_RAMP)):
        ys = [y + (i - 1) * 0.25 for y in range(len(rows))]
        values = [r['bySize'][size] for r in rows]
        ax.barh(ys, values, height=0.21, color=color, label=f'{size} คน')
        for y, v in zip(ys, values):
            ax.text(v, y, f' {v:,.0f}', va='center', fontsize=8.5)
    ax.set_yticks(range(len(rows)), [r['name'] + ('' if r['pass'] else ' ✕') for r in rows])
    ax.set(ylim=(len(rows) - 0.5, -0.5), xlabel=xlabel)
    ax.xaxis.get_major_locator().set_params(integer=True)
    ax.xaxis.set_major_formatter(lambda v, _: f'{v:,.0f}')
    ax.grid(axis='x')
    ax.tick_params(length=0)
    ax.legend(loc='lower right', bbox_to_anchor=(1, 1), ncols=3)
    save(fig, out, name)


def table(head, rows):
    def line(tag, cells):
        return '<tr>' + ''.join(f'<{tag}>{html.escape(str(c))}</{tag}>' for c in cells) + '</tr>'
    return ('<div class="scroll"><table>' + line('th', head)
            + ''.join(line('td', r) for r in rows) + '</table></div>')


def verdict(ok):
    return '✓ ผ่าน' if ok else '✕ ไม่ผ่าน'


def write_html(data, out):
    m = data['meta']
    sections = [(
        'เทียบเกณฑ์ NFR', '1-nfr.png',
        '1 วิชา · 200 คน · 20 กิจกรรม ยิงทีละคำขอ (นำเข้า: 500 แถว × 20 กิจกรรม) '
        'เป็นเวลาของ API เท่านั้น ยังไม่รวมเวลาที่เบราว์เซอร์วาดหน้า',
        table(['รายการ', 'NFR', 'จำนวนครั้ง', 'p50', 'p95', 'สูงสุด', 'เกณฑ์', 'ผล'],
              [[r['name'], r['nfr'], r['n'], fmt(r['p50']), fmt(r['p95']), fmt(r['max']),
                f'< {fmt(r["limitMs"])}', verdict(r['pass'])] for r in data['nfr']])),
        ('การกระจายของเวลาตอบ', '2-spread.png', 'แต่ละจุดคือหนึ่งคำขอ', '')]
    if data['load']:
        sections.append((
            'เมื่อมีผู้ใช้พร้อมกัน', '3-load.png',
            f'แต่ละคนยิงต่อเนื่องไม่หยุดพัก ขั้นละ {m["secondsPerStep"]:g} วินาที จึงหนักกว่าการใช้งานจริง',
            table(['ผู้ใช้', 'คำขอ', 'คำขอ/วินาที', 'p50', 'p95', 'ผิดพลาด'],
                  [[s['users'], f'{s["n"]:,}', f'{s["reqPerSec"]:,.0f}', fmt(s['p50']), fmt(s['p95']),
                    s['errors']] for s in data['load']])))
    sizes = list(data['queries'][0]['bySize'])
    sections.append((
        'จำนวน query ต่อคำขอ', '4-queries.png',
        'ผ่านเมื่อจำนวนเท่ากันทุกขนาดรายวิชา คือไม่มี N+1 ตามจำนวนนักศึกษา (NFR-02)',
        table(['รายการ', *(f'{s} คน' for s in sizes), 'ผล'],
              [[q['name'], *(q['bySize'][s] for s in sizes), verdict(q['pass'])]
               for q in data['queries']])))
    write_page(m, sections, out)


def write_page(m, sections, out):
    """sections = [(หัวข้อ, ไฟล์รูป, คำอธิบาย, ตาราง html)]"""
    body = ''.join(f'<section><h2>{t}</h2><p>{note}</p><img src="{img}" alt="กราฟ{t}">{tbl}</section>'
                   for t, img, note, tbl in sections)
    (out / 'report.html').write_text(f'''<!DOCTYPE html>
<html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>ผลทดสอบความเร็ว CMAS</title><style>
body{{font:16px/1.6 "Leelawadee UI","Noto Sans Thai",system-ui,sans-serif;color:{INK};background:#fff;
max-width:960px;margin:0 auto;padding:32px 16px}}
h1{{font-size:28px;margin:0}}h2{{font-size:20px;margin:40px 0 0}}p{{color:{MUTED};margin:4px 0 12px}}
img{{width:100%;height:auto}}.scroll{{overflow-x:auto}}
table{{border-collapse:collapse;width:100%;font-size:14px;font-variant-numeric:tabular-nums}}
th,td{{text-align:left;padding:6px 10px;border-bottom:1px solid {GRID};white-space:nowrap}}
th{{color:{MUTED};font-weight:600}}</style></head><body>
<h1>ผลทดสอบความเร็ว CMAS</h1><p>{html.escape(" · ".join([m['startedAt'].replace('T', ' '), commit_of(m), m['db'], m['machine']]))}</p>{body}</body></html>
''', encoding='utf-8')


def commit_of(m):
    return f'commit {m["commit"]}' + (' + แก้ไขที่ยังไม่ commit' if m['dirty'] else '')


def embed(out, name):
    """รูปในตัวไฟล์ html: ส่งต่อไฟล์เดียวได้"""
    return 'data:image/png;base64,' + base64.b64encode((out / name).read_bytes()).decode()


def write_formal(doc, sections, out):
    """รายงานฉบับส่งต่อ

    doc = {title, subtitle, facts: [(หัวข้อ, ค่า หรือรายการ)], summary: [(ผล, จำนวน)], findings: [ข้อความ]}
    sections = [{title, note, img, caption, table, tableCaption}]
    """
    esc = html.escape

    def value(v):
        return esc(v) if isinstance(v, str) else '<ul>' + ''.join(f'<li>{esc(x)}</li>' for x in v) + '</ul>'

    facts = ''.join(f'<tr><th>{esc(k)}</th><td>{value(v)}</td></tr>' for k, v in doc['facts'])
    counts = ''.join(f'<tr><th>{esc(k)}</th><td>{v}</td></tr>' for k, v in doc['summary'])
    body = ''
    for n, s in enumerate(sections, 2):
        body += (f'<section><h2>{n}. {esc(s["title"])}</h2><p>{esc(s["note"])}</p>'
                 f'<figure><img src="{embed(out, s["img"])}" alt="{esc(s["caption"])}">'
                 f'<figcaption>รูปที่ {n - 1} {esc(s["caption"])}</figcaption></figure>'
                 f'<p class="cap">ตารางที่ {n - 1} {esc(s["tableCaption"])}</p>{s["table"]}</section>')
    (out / 'report.html').write_text(f'''<!DOCTYPE html>
<html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>{esc(doc["title"])}</title><style>
body{{font:16px/1.65 "Leelawadee UI","Noto Sans Thai",system-ui,sans-serif;color:{INK};background:#fff;
max-width:960px;margin:0 auto;padding:48px 24px}}
header{{border-bottom:2px solid {INK};padding-bottom:16px}}
h1{{font-size:30px;line-height:1.35;margin:0;text-wrap:balance}}h2{{font-size:21px;margin:48px 0 4px}}
h3{{font-size:16px;margin:24px 0 4px}}p{{margin:4px 0 12px;max-width:75ch}}header p{{margin:4px 0 0;color:{MUTED}}}
figure{{margin:16px 0 28px}}img{{width:100%;height:auto;display:block}}
figcaption,.cap{{font-size:14px;color:{MUTED};margin:8px 0 6px}}
.scroll{{overflow-x:auto}}ul{{margin:0;padding-left:20px}}
table{{border-collapse:collapse;width:100%;font-size:14px;font-variant-numeric:tabular-nums}}
th,td{{text-align:left;padding:7px 10px;border-bottom:1px solid {GRID};vertical-align:top}}
th{{font-weight:600}}.scroll th,.scroll td{{white-space:nowrap}}.scroll tr:first-child th{{border-bottom:1px solid {INK}}}
.facts{{margin-top:20px;font-size:15px}}.facts th{{width:190px}}
.counts{{width:auto;min-width:280px;font-size:15px}}.counts td{{text-align:right}}
.counts tr:last-child>*{{border-top:1px solid {INK};font-weight:600}}
@media(max-width:600px){{body{{padding:24px 16px}}h1{{font-size:24px}}.facts th{{width:110px}}}}
@media print{{@page{{size:A4;margin:16mm}}body{{padding:0;max-width:none}}h2{{break-after:avoid}}
figure,tr{{break-inside:avoid}}.scroll{{overflow:visible}}.scroll table{{font-size:11px}}}}
</style></head><body>
<header><h1>{esc(doc["title"])}</h1><p>{esc(doc["subtitle"])}</p></header>
<table class="facts">{facts}</table>
<section><h2>1. สรุปผล</h2><table class="counts">{counts}</table>
<h3>ข้อค้นพบ</h3><ul>{"".join(f"<li>{esc(x)}</li>" for x in doc["findings"])}</ul></section>
{body}</body></html>
''', encoding='utf-8')


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    out = Path(sys.argv[1])
    data = json.loads((out / 'summary.json').read_text(encoding='utf-8'))
    with open(out / 'samples.csv', encoding='utf-8-sig', newline='') as f:
        samples = list(csv.DictReader(f))
    chart_nfr(data, out)
    chart_spread(data, samples, out)
    if data['load']:
        chart_load(data, out)
    chart_by_size(data['queries'], 'จำนวน query ต่อหนึ่งคำขอ', out, '4-queries.png')
    write_html(data, out)
    print(f'รายงาน: {out / "report.html"}')


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    sys.stderr.reconfigure(encoding='utf-8')
    main()

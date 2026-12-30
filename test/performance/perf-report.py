# -*- coding: utf-8 -*-
"""หน้าตาและกราฟที่ทุกรายงานใช้ร่วมกัน · รันตรงๆ = สร้างรายงานใหม่จากผลของ perf-test.py ไม่ต้องวัดใหม่

    python test/performance/perf-report.py reports/perf/<เวลา>

ค่าที่เทียบกันหลายรายการใช้กราฟเส้น · สัดส่วนของทั้งหมดใช้กราฟวงกลม · ตัวเลขดิบอยู่ในตารางที่กดเปิด
"""
import argparse
import base64
import csv
import html
import json
import sys
from datetime import datetime
from pathlib import Path

import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt  # noqa: E402
from matplotlib.font_manager import fontManager  # noqa: E402

BLUE, ORANGE, VIOLET, RED = '#257de0', '#f47230', '#7a4fc0', '#dc3c3d'
SIZE_RAMP = ['#84b9f3', '#338ced', '#1757ac']  # น้อย → มาก
PIE = [BLUE, ORANGE, VIOLET, '#c99700', '#12936a']  # ลำดับคงที่ ตรวจตาบอดสีแล้ว · เกินนี้รวมเป็น "อื่นๆ"
INK, MUTED, GRID, AXIS = '#191919', '#666666', '#e7e7e7', '#c2c2c2'
OWNER, REVIEWER = 'ทีมพัฒนา CMAS', 'ยังไม่ระบุ'
SUBTITLE = 'ระบบติดตามและประเมินผลลัพธ์การเรียนรู้ที่คาดหวังระดับรายวิชา (CMAS)'
THAI_MONTHS = ('มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน', 'กรกฎาคม',
               'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม')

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


def tidy(ax):
    ax.yaxis.set_major_formatter(lambda v, _: f'{v:,.0f}')
    ax.grid(axis='y')
    ax.tick_params(length=0, which='both')


def line(ax, xs, ys, color, label=None, ms=7):
    ax.plot(xs, ys, color=color, lw=2, marker='o', ms=ms, mec='white', mew=1.5 if ms > 5 else 0.6,
            label=label, zorder=3, clip_on=False)


def limit_line(ax, y, x=None, text=None, **kw):
    ax.axhline(y, color=MUTED, lw=1.5, ls=(0, (6, 4)), zorder=2)
    if text:
        ax.annotate(text, (x, y), xytext=(0, 3), textcoords='offset points', color=MUTED, va='bottom', **kw)


def point_labels(ax, ys, text):
    """ตัวเลขเหนือจุด พื้นขาวกันเส้นที่ชันพาดทับ"""
    for x, y in enumerate(ys):
        ax.annotate(text(y), (x, y), xytext=(0, 8), textcoords='offset points', ha='center', fontsize=9,
                    zorder=5, bbox={'facecolor': 'white', 'edgecolor': 'none', 'pad': 0.6})


def name_ticks(ax, names):
    """ชื่อรายการบนแกนนอน: เอียงเมื่อมีหลายรายการ"""
    many = len(names) > 5
    ax.set_xticks(range(len(names)), names, fontsize=9, rotation=28 if many else 0,
                  ha='right' if many else 'center', rotation_mode='anchor' if many else 'default')
    ax.set_xlim(-0.5, len(names) - 0.5)


def chart_limits(rows, out, name='1-nfr.png'):
    """p95 เป็นร้อยละของเกณฑ์ตัวเอง: รายการที่เกณฑ์ต่างกันจึงอยู่ในกราฟเดียวได้"""
    share = [r['p95'] / r['limitMs'] * 100 for r in rows]
    fig, ax = plt.subplots(figsize=(9.6, 4.4), layout='constrained')
    line(ax, range(len(rows)), share, BLUE)
    for x, (r, v) in enumerate(zip(rows, share)):
        if not r['pass']:
            ax.plot(x, v, 'o', color=RED, ms=9, mec='white', mew=1.5, zorder=4, clip_on=False)
        ax.annotate(fmt(r['p95']) + ('' if r['pass'] else '\n✕ ไม่ผ่าน'), (x, v), xytext=(0, 9),
                    textcoords='offset points', ha='center', fontsize=9, zorder=5,
                    bbox={'facecolor': 'white', 'edgecolor': 'none', 'pad': 0.8})
    limit_line(ax, 100, len(rows) - 0.55, 'เกณฑ์ 100%', ha='right')
    name_ticks(ax, [r['name'] for r in rows])
    tidy(ax)
    ax.set(ylim=(0, max(115, max(share) * 1.2)), ylabel='p95 คิดเป็น % ของเกณฑ์')
    save(fig, out, name)


def chart_panels(panels, out, name, xlabel, ylabel, cols=4, sharey=False, xticks=None):
    """กราฟเส้นช่องละหนึ่งรายการ · panels = [(ชื่อ, [(ป้าย, สี, xs, ys)])]"""
    lines = -(-len(panels) // cols)
    fig, axes = plt.subplots(lines, cols, figsize=(9.6, 2.1 * lines + 0.7), sharex=True, sharey=sharey,
                             squeeze=False, layout='constrained')
    top = max((v for _, series in panels for *_, ys in series for v in ys if v == v), default=1)
    for i, (ax, (title, series)) in enumerate(zip(axes.flat, panels)):
        mine = max((v for *_, ys in series for v in ys if v == v), default=1)
        for label, color, xs, ys in series:
            line(ax, xs, ys, color, label, ms=4 if len(xs) > 5 else 6)
        ax.set_ylim(0, (top if sharey else max(mine, 1)) * 1.2)
        ax.set_title(title, fontsize=9.5)
        if xticks:
            ax.set_xticks(xticks)
        else:
            ax.xaxis.get_major_locator().set_params(integer=True)
        ax.yaxis.get_major_locator().set_params(integer=True)
        tidy(ax)
        ax.tick_params(labelsize=8.5, labelbottom=i + cols >= len(panels))
    for ax in axes.flat[len(panels):]:
        ax.set_visible(False)
    fig.supxlabel(xlabel, color=MUTED, fontsize=10)
    fig.supylabel(ylabel, color=MUTED, fontsize=10)
    if len(panels[0][1]) > 1:
        fig.legend(*axes[0, 0].get_legend_handles_labels(), loc='outside upper right', ncols=4)
    save(fig, out, name)


def chart_by_size(rows, ylabel, out, name, cols=4, sharey=False):
    """เส้นราบ = ไม่ขึ้นกับจำนวนนักศึกษา · rows = [{name, bySize: {'50': ค่า, …}}]"""
    sizes = [int(z) for z in rows[0]['bySize']]
    chart_panels([(r['name'], [(None, BLUE, sizes, list(r['bySize'].values()))]) for r in rows],
                 out, name, 'จำนวนนักศึกษา', ylabel, cols, sharey, sizes)


def chart_load(data, out, name='3-load.png'):
    users = [s['users'] for s in data['load']]
    fig, (left, right) = plt.subplots(1, 2, figsize=(9.6, 3.8), layout='constrained')
    for key, color in (('p95', ORANGE), ('p50', BLUE)):
        values = [s[key] for s in data['load']]
        line(left, users, values, color, key)
        left.annotate(fmt(values[-1]), (users[-1], values[-1]), xytext=(8, 0),
                      textcoords='offset points', va='center')
    left.legend(loc='upper left')
    rates = [s['reqPerSec'] for s in data['load']]
    line(right, users, rates, BLUE)
    right.annotate(f'{rates[-1]:,.0f}', (users[-1], rates[-1]), xytext=(8, 0),
                   textcoords='offset points', va='center')
    left.set_title('เวลาตอบ (ms)')
    right.set_title('คำขอที่สำเร็จต่อวินาที')
    for ax in (left, right):
        ax.set(xlim=(0, users[-1] * 1.18), xlabel='ผู้ใช้พร้อมกัน')
        ax.set_ylim(0, None)
        ax.set_xticks(users)
        tidy(ax)
    save(fig, out, name)


def top_slices(values):
    """[(ชื่อ, ค่า)] → ห้าชิ้นที่ใหญ่ที่สุด ที่เหลือรวมเป็นชิ้นเดียว"""
    ranked = sorted((v for v in values if v[1]), key=lambda v: -v[1])
    if len(ranked) <= len(PIE):
        return ranked
    rest = ranked[len(PIE):]
    return ranked[:len(PIE)] + [(f'อื่นๆ ({len(rest)} รายการ)', sum(v for _, v in rest))]


def pie_on(ax, slices, unit):
    """slices = [(ชื่อ, ค่า[, สี])] · จำนวนและร้อยละอยู่ในคำอธิบายข้างกราฟ จึงไม่ทับกัน"""
    shown = [(s[0], s[1], s[2] if len(s) > 2 else (PIE + [AXIS])[min(i, len(PIE))])
             for i, s in enumerate(slices) if s[1]]
    total = sum(v for _, v, _ in shown)
    wedges, _ = ax.pie([v for _, v, _ in shown], colors=[c for *_, c in shown], startangle=90,
                       counterclock=False, wedgeprops={'edgecolor': 'white',
                                                       'linewidth': 2 if len(shown) > 1 else 0})

    def percent(v):
        share = v / total * 100
        # ไม่ปัดเป็น 0% หรือ 100% เมื่อยังมีส่วนอื่นอยู่
        return '<1%' if share < 1 else '>99%' if 99 < share < 100 else f'{share:.0f}%'
    ax.legend(wedges, [f'{n}  {v:,.0f} {unit} ({percent(v)})' for n, v, _ in shown],
              loc='center left', bbox_to_anchor=(1.02, 0.5), labelcolor=INK, fontsize=10)


def chart_pie(slices, unit, out, name):
    fig, ax = plt.subplots(figsize=(9.6, 2.9))
    fig.subplots_adjust(left=0.08, right=0.38, top=0.98, bottom=0.02)
    pie_on(ax, slices, unit)
    fig.savefig(out / name, facecolor='white')
    plt.close(fig)


def table(head, rows):
    def line(tag, cells):
        return '<tr>' + ''.join(f'<{tag}>{html.escape(str(c))}</{tag}>' for c in cells) + '</tr>'
    return ('<div class="scroll"><table>' + line('th', head)
            + ''.join(line('td', r) for r in rows) + '</table></div>')


def verdict(ok):
    return '✓ ผ่าน' if ok else '✕ ไม่ผ่าน'


def commit_of(m):
    if m.get('site'):  # เว็บไม่ได้บอกว่าตัวเองเป็น commit ไหน
        return f'เว็บที่ {m["site"]} (ไม่ทราบ commit) · ชุดทดสอบจาก commit {m["commit"]}'
    return f'commit {m["commit"]}' + (' + แก้ไขที่ยังไม่ commit' if m['dirty'] else '')


def embed(out, name):
    """รูปในตัวไฟล์ html: ส่งต่อไฟล์เดียวได้"""
    return 'data:image/png;base64,' + base64.b64encode((out / name).read_bytes()).decode()


def thai_when(iso):
    when = datetime.fromisoformat(iso)
    return f'{when.day} {THAI_MONTHS[when.month - 1]} {when.year + 543} เวลา {when:%H:%M} น.'


def facts(m, purpose, criteria, method, limits, owner=OWNER, reviewer=REVIEWER, environment=()):
    """หัวรายงานเก้าแถว เหมือนกันทุกฉบับ"""
    return [('วันที่ทดสอบ', thai_when(m['startedAt'])), ('ผู้จัดทำ', owner), ('ผู้ตรวจสอบ', reviewer),
            ('วัตถุประสงค์', purpose), ('เกณฑ์', criteria), ('รุ่นที่ทดสอบ', commit_of(m)),
            ('สภาพแวดล้อม', [f'ฐานข้อมูล: {m["db"]}', f'เครื่อง: {m["machine"]}', *environment]),
            ('วิธีวัด', method), ('ข้อจำกัด', limits)]


def verdict_slices(good, bad, other=0, other_name='วัดไม่สำเร็จ'):
    return [('ผ่าน', good, BLUE), ('ไม่ผ่าน', bad, RED), (other_name, other, AXIS)]


def add_name_args(ap):
    ap.add_argument('--owner', default=OWNER, help='ชื่อผู้จัดทำบนหัวรายงาน')
    ap.add_argument('--reviewer', default=REVIEWER, help='ชื่อผู้ตรวจสอบบนหัวรายงาน')


def write_formal(doc, sections, out, file='report.html'):
    """รายงานฉบับส่งต่อ: ไฟล์เดียว รูปอยู่ในตัว

    doc = {title, facts: [(หัวข้อ, ค่า หรือรายการ)], summary: ชิ้นของกราฟวงกลม, unit, findings: [ข้อความ],
           back: ลิงก์กลับ (ไม่ใส่ก็ได้)}
    sections = [{title, note, img, caption, table, tableCaption, html}] ใส่เฉพาะที่มี
    """
    esc = html.escape
    count = {'fig': 0, 'table': 0}

    def value(v):
        return esc(v) if isinstance(v, str) else '<ul>' + ''.join(f'<li>{esc(x)}</li>' for x in v) + '</ul>'

    def figure(img, caption):
        count['fig'] += 1
        return (f'<figure><img src="{embed(out, img)}" alt="{esc(caption)}">'
                f'<figcaption>รูปที่ {count["fig"]} {esc(caption)}</figcaption></figure>')

    prefix = '' if file == 'report.html' else file.removesuffix('.html') + '-'
    chart_pie(doc['summary'], doc['unit'], out, f'{prefix}0-summary.png')
    total = sum(s[1] for s in doc['summary'])
    summary = figure(f'{prefix}0-summary.png', f'ผลการทดสอบ รวม {total:,} {doc["unit"]}')
    rows = ''.join(f'<tr><th>{esc(k)}</th><td>{value(v)}</td></tr>' for k, v in doc['facts'])
    body = ''
    for n, s in enumerate(sections, 2):
        body += f'<section><h2>{n}. {esc(s["title"])}</h2>'
        if s.get('note'):
            body += f'<p>{esc(s["note"])}</p>'
        if s.get('img'):
            body += figure(s['img'], s['caption'])
        if s.get('table'):
            count['table'] += 1
            body += (f'<details><summary>ตารางที่ {count["table"]} {esc(s["tableCaption"])}</summary>'
                     f'{s["table"]}</details>')
        body += s.get('html', '') + '</section>'
    back = f'<nav><a href="{esc(doc["back"])}">← รายงานทั้งหมด</a></nav>' if doc.get('back') else ''
    (out / file).write_text(f'''<!DOCTYPE html>
<html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>{esc(doc["title"])}</title><style>
body{{font:16px/1.65 "Leelawadee UI","Noto Sans Thai",system-ui,sans-serif;color:{INK};background:#fff;
max-width:960px;margin:0 auto;padding:48px 24px}}
header{{border-bottom:2px solid {INK};padding-bottom:16px}}a{{color:#1757ac}}nav{{margin-bottom:16px;font-size:14px}}
h1{{font-size:30px;line-height:1.35;margin:0;text-wrap:balance}}h2{{font-size:21px;margin:48px 0 4px}}
h3{{font-size:16px;margin:24px 0 4px}}p{{margin:4px 0 12px;max-width:75ch}}header p{{margin:4px 0 0;color:{MUTED}}}
figure{{margin:16px 0 20px}}img{{width:100%;height:auto;display:block}}
figcaption{{font-size:14px;color:{MUTED};margin:8px 0 6px}}
details{{border-bottom:1px solid {GRID}}}summary{{cursor:pointer;padding:8px 0;font-size:14px;overflow-wrap:anywhere}}
.scroll{{overflow-x:auto;margin-bottom:12px}}ul{{margin:0;padding-left:20px}}
table{{border-collapse:collapse;width:100%;font-size:14px;font-variant-numeric:tabular-nums}}
th,td{{text-align:left;padding:7px 10px;border-bottom:1px solid {GRID};vertical-align:top}}
th{{font-weight:600}}.scroll th,.scroll td{{white-space:nowrap}}.scroll tr:first-child th{{border-bottom:1px solid {INK}}}
.wrap th,.wrap td{{white-space:normal;overflow-wrap:anywhere}}.wrap td+td{{white-space:nowrap}}.why td+td{{white-space:normal}}.why :nth-child(3),.why :nth-child(4){{white-space:nowrap}}
.facts{{margin-top:20px;font-size:15px}}.facts th{{width:190px}}.bad{{color:#b32425;font-weight:600}}
pre{{white-space:pre-wrap;overflow-wrap:anywhere;font-size:12.5px;line-height:1.5;background:#f6f6f6;padding:12px;
max-height:420px;overflow:auto;margin:4px 0 12px}}
@media(max-width:600px){{body{{padding:24px 16px}}h1{{font-size:24px}}.facts th{{width:110px}}}}
@media print{{@page{{size:A4;margin:16mm}}body{{padding:0;max-width:none}}nav{{display:none}}
details::details-content{{content-visibility:visible;height:auto}}pre{{max-height:none}}h2{{break-after:avoid}}
figure,tr{{break-inside:avoid}}.scroll{{overflow:visible}}.scroll table{{font-size:11px}}}}
</style></head><body>{back}
<header><h1>{esc(doc["title"])}</h1><p>{SUBTITLE}</p></header>
<table class="facts">{rows}</table>
<section><h2>1. สรุปผล</h2>{summary}
<h3>ข้อค้นพบ</h3><ul>{"".join(f"<li>{esc(x)}</li>" for x in doc["findings"])}</ul></section>
{body}</body></html>
''', encoding='utf-8')


def limit_findings(rows, what='รายการ'):
    """ผ่านกี่รายการ อะไรเกิน และอะไรใกล้เกณฑ์ที่สุด"""
    good = [r for r in rows if r['pass']]
    out = [f'{len(good)} จาก {len(rows)} {what}ใช้เวลาต่ำกว่าเกณฑ์ (ตัดสินด้วย p95)']
    out += [f'{r["name"]} เกินเกณฑ์: p95 {fmt(r["p95"])} จากเกณฑ์ {fmt(r["limitMs"])}'
            for r in rows if not r['pass'] and r['p95'] is not None]
    if good:
        near = max(good, key=lambda r: r['p95'] / r['limitMs'])
        out.append(f'รายการที่ผ่านแต่ใกล้เกณฑ์ที่สุดคือ {near["name"]} p95 {fmt(near["p95"])} '
                   f'({near["p95"] / near["limitMs"]:.0%} ของเกณฑ์)')
    return out


def write_report(out, owner=OWNER, reviewer=REVIEWER):
    """รายงานของ perf-test.py จาก summary.json กับ samples.csv"""
    data = json.loads((out / 'summary.json').read_text(encoding='utf-8'))
    with open(out / 'samples.csv', encoding='utf-8-sig', newline='') as f:
        samples = [s for s in csv.DictReader(f) if s['phase'] == 'single']
    m, rows, load, queries = data['meta'], data['nfr'], data['load'], data['queries']
    singles = [r for r in rows if r['nfr'] != 'NFR-03']
    chart_limits(rows, out)
    chart_panels([(r['name'], [(None, BLUE, range(1, r['n'] + 1),
                                [float(s['ms']) for s in samples if s['name'] == r['name']])])
                  for r in singles], out, '2-spread.png', 'ครั้งที่', 'เวลาตอบ (ms)')
    chart_by_size(queries, 'จำนวน query ต่อหนึ่งคำขอ', out, '4-queries.png', sharey=True)
    sections = [
        {'title': 'เวลาตอบเทียบเกณฑ์', 'img': '1-nfr.png',
         'note': 'ตัวเลขบนจุดคือ p95 · เส้นช่วยเทียบระหว่างรายการ ไม่ได้แสดงลำดับเวลา · จุดยิ่งต่ำยิ่งเร็วกว่าเกณฑ์',
         'caption': 'p95 ของแต่ละรายการ คิดเป็นร้อยละของเกณฑ์', 'tableCaption': 'เวลาตอบเทียบเกณฑ์',
         'table': table(['รายการ', 'NFR', 'จำนวนครั้ง', 'p50', 'p95', 'สูงสุด', 'เกณฑ์', 'ผล'],
                        [[r['name'], r['nfr'], r['n'], fmt(r['p50']), fmt(r['p95']), fmt(r['max']),
                          f'< {fmt(r["limitMs"])}', verdict(r['pass'])] for r in rows])},
        {'title': 'ความสม่ำเสมอในแต่ละครั้ง', 'img': '2-spread.png',
         'note': 'เส้นที่ราบแปลว่าเวลาคงที่ · แกนตั้งของแต่ละช่องไม่เท่ากัน',
         'caption': 'เวลาตอบของแต่ละคำขอ แยกตามรายการ'}]
    found = limit_findings(rows)
    if load:
        chart_load(data, out)
        sections.append({
            'title': 'เมื่อมีผู้ใช้พร้อมกัน', 'img': '3-load.png',
            'note': f'แต่ละคนยิงต่อเนื่องไม่หยุดพัก ขั้นละ {m["secondsPerStep"]:g} วินาที จึงหนักกว่าการใช้งานจริง '
                    'SRS ไม่มีเกณฑ์เวลาสำหรับกรณีนี้',
            'caption': 'เวลาตอบและคำขอต่อวินาทีเมื่อผู้ใช้เพิ่มขึ้น', 'tableCaption': 'ผลเมื่อมีผู้ใช้พร้อมกัน',
            'table': table(['ผู้ใช้', 'คำขอ', 'คำขอ/วินาที', 'p50', 'p95', 'ผิดพลาด'],
                           [[s['users'], f'{s["n"]:,}', f'{s["reqPerSec"]:,.0f}', fmt(s['p50']),
                             fmt(s['p95']), s['errors']] for s in load])})
        last, errors = load[-1], sum(s['errors'] for s in load)
        found.append(f'ผู้ใช้ {last["users"]} คนพร้อมกัน: มัธยฐาน {fmt(last["p50"])} · p95 {fmt(last["p95"])} · '
                     f'รับได้ {last["reqPerSec"]:,.0f} คำขอต่อวินาที · ผิดพลาดรวมทุกขั้น {errors} คำขอ')
    grown = [q['name'] for q in queries if not q['pass']]
    found.append('จำนวน query เพิ่มตามจำนวนนักศึกษา: ' + ', '.join(grown) if grown
                 else 'จำนวน query เท่ากันทุกขนาดรายวิชา ไม่พบ N+1')
    sizes = list(queries[0]['bySize'])
    sections.append({
        'title': 'จำนวน query ต่อคำขอ', 'img': '4-queries.png',
        'note': 'เส้นราบแปลว่าจำนวนเท่ากันทุกขนาดรายวิชา คือไม่มี N+1 ตามจำนวนนักศึกษา (NFR-02)',
        'caption': 'จำนวน query ที่วิชา ' + ', '.join(sizes) + ' คน', 'tableCaption': 'จำนวน query ต่อคำขอ',
        'table': table(['รายการ', *(f'{z} คน' for z in sizes), 'ผล'],
                       [[q['name'], *(q['bySize'][z] for z in sizes), verdict(q['pass'])] for q in queries])})
    good = sum(r['pass'] for r in rows)
    write_formal({
        'title': 'รายงานผลการทดสอบความเร็วของ API',
        'facts': facts(m, 'วัดเวลาตอบของ API เทียบเกณฑ์ และตรวจว่ายังตอบได้เมื่อมีผู้ใช้พร้อมกัน',
                       ['NFR-01: หน้าที่มีตาราง < 2 วินาที', 'NFR-02: คำนวณผลลัพธ์ < 1 วินาที',
                        'NFR-03: นำเข้าคะแนน 500 แถว < 10 วินาที'],
                       f'รายการละ {singles[0]["n"]} ครั้ง ยิงทีละคำขอ ที่ 1 วิชา 200 นักศึกษา 20 กิจกรรม '
                       f'· นำเข้า {rows[-1]["n"]} ครั้ง ที่ 500 นักศึกษา',
                       ['เป็นเวลาของ API เท่านั้น ไม่รวมเวลาที่เบราว์เซอร์วาดหน้า',
                        'ใช้ข้อมูลสังเคราะห์'], owner, reviewer),
        'summary': verdict_slices(good, len(rows) - good), 'unit': 'รายการ', 'findings': found,
    }, sections, out)
    print(f'รายงาน: {out / "report.html"}')


def main():
    ap = argparse.ArgumentParser(description='สร้างรายงานของ perf-test.py ใหม่จากผลเดิม')
    ap.add_argument('out', type=Path, help='โฟลเดอร์ผล เช่น reports/perf/<เวลา>')
    add_name_args(ap)
    args = ap.parse_args()
    write_report(args.out, args.owner, args.reviewer)


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    sys.stderr.reconfigure(encoding='utf-8')
    main()

# -*- coding: utf-8 -*-
"""เทียบผล online กับ local ทีละรายการ แล้วบอกว่าอะไรเสีย ที่ไหน เพราะอะไร (ใช้โดย test-report.py --online)

หลักคิด: รายการเดียวกันรันสองที่ ต่างกันแค่ปลายทาง
  เสียทั้งสองที่      → โค้ดหรือเกณฑ์
  เสียเฉพาะ online  → ฐานข้อมูล เครือข่าย หรือการตั้งค่าของเว็บ
ข้อความสาเหตุมาจากหลักฐานใน log และเวลาที่วัดได้ ข้อที่เดาจากรูปแบบ error ขึ้นต้นด้วย "น่าจะ"
"""
import csv
import json
import re
import shutil
from pathlib import Path

SPEED_KEYS = ('perf-api', 'perf-my', 'perf-pages', 'perf-flow')
KEYS = ('db-connect', 'db-migrate', 'db-drift', 'e2e', *SPEED_KEYS)
PAGE_LIMIT_MS = 2000  # NFR-01 ใช้กับทุกหน้า (perf-pages.py)
ANSI = re.compile(r'\x1b\[[0-9;]*m')

# รหัสที่ API ตอบ ไม่ใช่เลขบรรทัดหรือจำนวนคน
ANSWERED = r'(?:→|ตอบ|[Ss]tatus(?: code)?:?|HTTP) ?'
# แถวแรกที่ตรงชนะ
CAUSES = [
    (r'refused a sign-in link stored in DATABASE_URL', 'เว็บใช้ฐานข้อมูลคนละตัวกับ DATABASE_URL'),
    (r'did not become healthy', 'เว็บหรือ API ไม่ตอบ: ยังไม่ได้ deploy, หลับอยู่ หรือ URL ผิด'),
    (r'P1000|password authentication failed|Tenant or user not found', 'รหัสผ่านหรือชื่อผู้ใช้ใน DATABASE_URL ผิด'),
    (r"P1001|Can't reach database", 'ต่อฐานข้อมูลไม่ได้: Supabase ถูกพัก (paused), เน็ตหลุด หรือพอร์ต 5432 ถูกปิด'),
    (r'P2024|connection pool|max clients|MaxClientsInSession|too many (clients|connections)',
     'การเชื่อมต่อฐานข้อมูลเต็ม: มีเซิร์ฟเวอร์อื่นใช้ Supabase อยู่ (เช่น npm run dev)'),
    (r'P2028|Transaction (already closed|API error)', 'transaction นานเกินเวลา: หลาย query ต่อกันผ่านเครือข่าย'),
    (r'P2021|P2022|(column|relation) .+ does not exist', 'ฐานข้อมูลไม่มีตารางหรือคอลัมน์ที่โค้ดใช้: ยังไม่ได้รัน migration'),
    (r'have not yet been applied', 'ฐานข้อมูลยังไม่ได้รัน migration ล่าสุด: npm run db:migrate:deploy'),
    (r'EADDRINUSE|is already used', 'พอร์ตถูกใช้อยู่: มีการทดสอบรอบอื่นค้าง'),
    (r'ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|fetch failed|ERR_(CONNECTION|INTERNET|NAME)',
     'น่าจะเป็นเครือข่าย: ต่อปลายทางไม่ได้หรือหลุดกลางทาง'),
    (ANSWERED + r'429\b', 'ส่งคำขอถี่เกินเพดาน (rate limit)'),
    (ANSWERED + r'5\d\d\b', 'เซิร์ฟเวอร์ผิดพลาดภายใน (5xx) ดู log ของเซิร์ฟเวอร์'),
    (ANSWERED + r'403\b', 'น่าจะเป็น CORS_ORIGIN ไม่ตรงกับโดเมนของเว็บ หรือไม่มีสิทธิ์'),
    (r'strict mode violation', 'หน้าจอมีปุ่มหรือช่องชื่อซ้ำ ชุดทดสอบเลือกไม่ได้: ข้อมูลตั้งต้นต่างกัน หรือหน้าจอเปลี่ยน'),
    (r'[Tt]imeout|[Tt]imed out', 'น่าจะรอคำตอบหรือหน้าจอนานเกินเวลาที่ตั้งไว้'),
]


def _json(path):
    return json.loads(path.read_text(encoding='utf-8'))


def _steps(out):
    path = out / 'data/steps.tsv'
    if not path.exists():
        return {}
    with open(path, encoding='utf-8', newline='') as f:
        return {name: (int(code), int(sec)) for name, code, sec in csv.reader(f, delimiter='\t')}


def _log(out, key):
    path = out / 'logs' / f'{key}.log'
    return ANSI.sub('', path.read_text(encoding='utf-8', errors='replace')).strip() if path.exists() else ''


def _ms(ms):
    return f'{ms / 1000:.1f} วินาที' if ms >= 1000 else f'{ms:.0f} ms'


# ── ผล local ที่ใช้เทียบ ───────────────────────────────────────────────────

def _parts(key):
    return {'e2e': ['data/e2e.json', 'journey-detail'],
            **{k: [f'{k}/summary.json'] for k in SPEED_KEYS}}.get(key, [])


def copy_local(reports, out, keys):
    """คัดลอกผล local ล่าสุดของแต่ละชุดไว้ที่ out/local/<ชุด> · แต่ละชุดอาจมาจากคนละรอบ"""
    runs = sorted((d for d in reports.glob('all-*') if (d / 'data/meta.json').exists()),
                  key=lambda d: _json(d / 'data/meta.json')['startedAt'], reverse=True)
    for key in keys:
        run = next((d for d in runs if key in _steps(d) and all((d / p).exists() for p in _parts(key))), None)
        if not run:
            continue
        for part in ('data/meta.json', 'data/steps.tsv', f'logs/{key}.log', *_parts(key)):
            source, target = run / part, out / 'local' / key / part
            target.parent.mkdir(parents=True, exist_ok=True)
            if source.is_dir():
                shutil.copytree(source, target)
            elif source.exists():
                shutil.copy(source, target)


def local_of(out, key):
    folder = out / 'local' / key
    return folder if (folder / 'data/meta.json').exists() else None


# ── ผลทีละรายการ ──────────────────────────────────────────────────────────

def _item(name, ok, where, ms=None, limit=None, error='', rare=False, mid=None):
    """rare = มีรายการนี้เฉพาะตอนที่เสีย ไม่เจอแปลว่าผ่าน · mid = ค่ากลางของรอบที่วัด"""
    return {'name': name, 'ok': ok, 'where': where, 'ms': ms, 'limit': limit, 'error': error, 'rare': rare,
            'mid': mid}


def _e2e(out):
    """เคสของ Playwright พร้อมขั้นที่ล้มและคำขอที่เซิร์ฟเวอร์ผิดพลาดในขั้นนั้น"""
    path = out / 'data/e2e.json'
    if not path.exists():
        return []
    data, found = _json(path), []
    calls = [c for f in sorted((out / 'journey-detail').glob('*.json')) for c in _json(f)]

    def walk(suite, trail):
        for spec in suite.get('specs', []):
            for t in spec['tests']:
                last = t['results'][-1] if t['results'] else {}
                name = ' › '.join([*trail, spec['title']])
                if t['projectName'] != 'chromium':
                    name += f' [{t["projectName"]}]'
                where, errors = f'{spec["file"]}:{spec["line"]}', last.get('errors', [])
                if t['status'] == 'unexpected':
                    spots = [e['location'] for e in errors if e.get('location')]
                    if spots:
                        where = f'{Path(spots[0]["file"]).name}:{spots[0]["line"]}'
                    step = next((s['title'] for s in last.get('steps', []) if s.get('error')), None)
                    if step:
                        where += f' · ขั้น "{step}"'
                        bad = [c for c in calls if c['step'] == step and c['status'] >= 500]
                        if bad:
                            where += f' · {bad[-1]["method"]} {bad[-1]["url"]} ตอบ {bad[-1]["status"]}'
                found.append(_item(name, {'expected': True, 'unexpected': False}.get(t['status']), where,
                                   last.get('duration', 0),
                                   error='\n'.join(e.get('message', '') for e in errors)))
        for sub in suite.get('suites', []):
            walk(sub, [*trail, sub['title']])

    for top in data['suites']:
        walk(top, [])
    return found + [_item('ชุดทดสอบเริ่มไม่ได้', False, 'Playwright', error=e.get('message', ''), rare=True)
                    for e in data.get('errors', [])]


def _speed(out, key, paths):
    path = out / key / 'summary.json'
    data = _json(path) if path.exists() else {}
    found = []
    for r in data.get('nfr', []):
        where = {'perf-api': f'GET {paths.get(r["name"], "")}' if r['name'] in paths
                 else 'POST scores/import/preview + commit',
                 'perf-my': 'perf-my-tests.py'}.get(key, f'workflow ที่ {r.get("students")} คน')
        found.append(_item(r['name'], bool(r['pass']), where, r['p95'], r['limitMs'],
                           '' if r['p95'] is not None else 'ไม่มีรอบใดสำเร็จ', mid=r.get('p50')))
    for q in data.get('queries', []):
        sizes = ' · '.join(f'{z} คน = {n}' for z, n in q['bySize'].items())
        found.append(_item(f'{q["name"]} (จำนวน query)', q['pass'], f'GET {paths.get(q["name"], "")}',
                           error='' if q['pass'] else f'จำนวน query ไม่เท่ากันทุกขนาดรายวิชา: {sizes}'))
    for r in data.get('pages', []):
        slow = max(('first', 'reload'), key=lambda k: r[k]['p95'])
        found.append(_item(r['name'], r[slow]['p95'] < PAGE_LIMIT_MS,
                           'หน้าเว็บ ' + ('เปิดครั้งแรก' if slow == 'first' else 'รีโหลด'), r[slow]['p95'],
                           PAGE_LIMIT_MS, mid=r[slow]['p50']))
    found += [_item(name, False, 'หน้าเว็บ', error='เปิดหน้าไม่สำเร็จ', rare=True) for name in data.get('broken', [])]
    failures = {}
    for f in data.get('failures', []):
        failures.setdefault(f['step'], []).append(f)
    found += [_item(f'ขั้น {step}', False, f'workflow ที่ {fs[0]["students"]} คน · ล้ม {len(fs)} ครั้ง',
                    error=fs[0]['error'], rare=True) for step, fs in failures.items()]
    if key == 'perf-my':
        found += [_item(m[1], False, f'perf-my-tests.py:{m[2]}', error=m[3], rare=True)
                  for m in re.finditer(r'✕ (.+?) \(บรรทัด (\S+)\) (.+)', _log(out, key))]
    return found


def items(out, key, labels, paths):
    """ทุกรายการของหนึ่งชุด · [] = ชุดนี้ไม่ได้รัน"""
    steps = _steps(out)
    if key not in steps:
        return []
    code, _ = steps[key]
    if key in labels:
        return [_item(labels[key], not code, 'ฐานข้อมูล', error=_log(out, key)[-1500:] if code else '')]
    found = _e2e(out) if key == 'e2e' else _speed(out, key, paths)
    if not found or (code and all(i['ok'] is not False for i in found)):
        found.append(_item('ทั้งชุด', False, f'logs/{key}.log', error=_log(out, key)[-1500:], rare=True))
    return found


# ── วิเคราะห์ ────────────────────────────────────────────────────────────

def first_line(error):
    """บรรทัดที่บอกสาเหตุ ไม่ใช่ stack"""
    lines = [x.strip() for x in ANSI.sub('', error).splitlines() if x.strip() not in ('', 'Error:')]
    told = [x for x in lines if re.search(r'error|refused|fail|ล้มเหลว|ตอบ \d|not yet|^P\d{4}', x, re.I)]
    text = (told or lines or [''])[0]
    return text if len(text) <= 220 else text[:219] + '…'


def _reason(item, base, rtt, queries):
    if item['error']:
        text = ANSI.sub('', item['error']) + ' ' + item['where']
        known = next((why for pattern, why in CAUSES if re.search(pattern, text)), None)
        return [x for x in (known, first_line(item['error'])) if x]
    if item['ms'] is None or item['limit'] is None:
        return []
    out = [f'ช้าเกินเกณฑ์: {_ms(item["ms"])} จากเกณฑ์ {_ms(item["limit"])}']
    if item['mid'] is not None and item['mid'] < item['limit']:
        out.append(f'ค่ากลาง {_ms(item["mid"])} อยู่ในเกณฑ์: ช้าแค่บางรอบ น่าจะเป็นเน็ตหรือเครื่องสะดุด รันซ้ำก่อนสรุป')
    if base and base['ms']:
        out.append(f'local ใช้ {_ms(base["ms"])} ช้าลง {item["ms"] / base["ms"]:.1f} เท่า')
    if rtt:
        count = queries.get(item['name'])
        out.append((f'หนึ่งคำขอใช้ {count} query · ' if count else '') + f'ไป–กลับฐานข้อมูล {rtt:.0f} ms ต่อ query')
    return out


def diagnose(out, keys, labels, paths, rtt=None):
    """→ (รายการที่เสีย, รายการที่วัดเวลาได้ทั้งสองที่, สรุปต่อชุด)"""
    broken, timed, suites = [], [], {}
    summary = out / 'perf-api/summary.json'
    queries = {q['name']: max(q['bySize'].values()) for q in _json(summary)['queries']} if summary.exists() else {}
    for key in keys:
        mine = items(out, key, labels, paths)
        if not mine:
            continue
        local = local_of(out, key)
        base = {i['name']: i for i in items(local, key, labels, paths)} if local else {}
        # รายการที่มีเฉพาะตอนเสีย: อีกฝั่งรันแล้วไม่เจอ = ผ่าน
        if local:
            for i in mine:
                if i['rare']:
                    base.setdefault(i['name'], {**i, 'ok': True, 'ms': None, 'error': ''})
            seen = {i['name'] for i in mine}
            mine += [{**b, 'ok': True, 'ms': None, 'error': ''} for b in base.values()
                     if b['rare'] and b['name'] not in seen]
        # ชุดของ local ที่พังทั้งชุดไม่มีรายการย่อยให้เทียบ
        shared = [base[i['name']] for i in mine if i['name'] in base]
        suites[key] = {'online': [i['ok'] for i in mine], 'local': [i['ok'] for i in shared],
                       'when': _json(local / 'data/meta.json') if local else None}
        for i in mine:
            b = base.get(i['name'])
            if i['ok'] is False:
                where = ('ไม่มีผล local ให้เทียบ' if not b else
                         'เสียที่ local ด้วย: ปัญหาอยู่ที่โค้ดหรือเกณฑ์ ไม่ใช่อินเทอร์เน็ต' if b['ok'] is False else
                         'local ผ่าน: ปัญหาอยู่ที่ฐานข้อมูล เครือข่าย หรือการตั้งค่าของเว็บ')
                broken.append({'key': key, **i, 'local': b and b['ok'], 'verdict': where,
                               'reasons': _reason(i, b, rtt, queries if key in ('perf-api', 'perf-flow') else {})})
            if i['limit'] and i['ms'] is not None and b and b['ms']:
                timed.append({'key': key, 'name': i['name'], 'local': b['ms'], 'online': i['ms'],
                              'limit': i['limit'], 'ok': i['ok']})
        # ชุดที่ local เสียแต่ online ผ่าน
        broken += [{'key': key, **b, 'local': False, 'ok': True, 'reasons': _reason(b, None, None, {}),
                    'verdict': 'online ผ่าน: เสียเฉพาะรอบ local ที่ใช้เทียบ'}
                   for i in mine for b in [base.get(i['name'])] if b and i['ok'] and b['ok'] is False]
    broken.sort(key=lambda b: (b['ok'] is True, b['local'] is False))
    return broken, timed, suites

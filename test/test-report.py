# -*- coding: utf-8 -*-
"""รันการทดสอบทุกชุดของระบบ แล้วสร้างรายงานหน้าตาเดียวกันทุกฉบับ

    npm run test:report                              # ทุกชุด (mutation test ช้าที่สุด ราว 40 นาที)
    npm run test:report -- --skip mutation           # ข้ามบางชุด
    npm run test:report -- --only static,unit        # เฉพาะบางชุด
    npm run test:report -- --from reports/all-<เวลา>  # สร้างรายงานใหม่จากผลเดิม ไม่ต้องรัน
    npm run test:online                              # กับ Supabase: อะไรเสีย ที่ไหน เพราะอะไร เทียบกับ local
    npm run test:online -- --only e2e                # เฉพาะบางชุด: db, e2e, perf

ชุด: static · unit · db · mutation · e2e · perf · เปิดผลที่ reports/all-<เวลา>/index.html
ใช้ Postgres ชั่วคราวใน Docker ทุกชุด ไม่แตะฐานข้อมูลใน app/server/.env · ยกเว้น --online ที่ใช้ฐานข้อมูลนั้น
(ผลที่ reports/online-<เวลา>/ · ตัวเลือก --url --api --read-only --clean ดู test/e2e/run-online.mjs)
ต้องมี: Docker, Google Chrome, pip install matplotlib openpyxl
"""
import argparse
import csv
import html
import importlib.util
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path

import compare_local


def _load(file):
    spec = importlib.util.spec_from_file_location(file.replace('-', '_'),
                                                  Path(__file__).parent / 'performance' / f'{file}.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


perf, report = _load('perf-test'), _load('perf-report')
plt, esc, ROOT = report.plt, html.escape, perf.ROOT
GROUPS = ('static', 'unit', 'db', 'mutation', 'e2e', 'perf')
ONLINE_GROUPS = {'db': ('db-connect', 'db-migrate', 'db-drift'), 'e2e': ('e2e',), 'perf': compare_local.SPEED_KEYS}
ANSI = re.compile(r'\x1b\[[0-9;]*m')

CHECKS = {'format-check': 'รูปแบบโค้ด (Prettier)', 'lint': 'กฎการเขียนโค้ด (ESLint)',
          'typecheck': 'ชนิดข้อมูล (TypeScript)', 'db-validate': 'schema.prisma', 'api-design': 'รูปแบบ API',
          'doc-links': 'ลิงก์ในเอกสาร', 'excel-addin': 'ไฟล์ Excel add-in', 'build': 'Build',
          'db-connect': 'เชื่อมต่อฐานข้อมูล', 'db-migrate': 'Migration จากฐานเปล่า', 'db-drift': 'Schema ตรงกับ migration',
          'db-seed': 'ข้อมูลตั้งต้น', 'db-seed-again': 'ข้อมูลตั้งต้นซ้ำ'}
E2E_AREAS = {'a11y': 'Accessibility', 'api-boundary': 'ขอบเขตของ API', 'acceptance': 'เกณฑ์ตรวจรับ',
             'browser': 'พื้นฐานของเบราว์เซอร์', 'journey': 'กรอกทุกฟอร์มจนจบ'}
SPEED = {'perf-api': ('ความเร็วของ API', 'perf'),
         'perf-my': ('ความเร็วของเคสที่ทีมกำหนด', 'perf:my'),
         'perf-pages': ('ความเร็วเปิดหน้าเว็บ', 'perf:pages'),
         'perf-flow': ('ความเร็วตลอดขั้นตอนการใช้งาน', 'perf:flow')}
PATHS = {name: path.replace('{c}', ':id') for name, path, *_ in perf.ENDPOINTS}


RUN_ONLINE = 'test/e2e/run-online.mjs'
FLOW_DB = 'test/performance/data/flow-db.ts'


# ── รัน ──────────────────────────────────────────────────────────────────

class Runner:
    def __init__(self, out):
        self.out, self.stopped = out, False
        for sub in ('logs', 'data'):
            (out / sub).mkdir(parents=True)

    def step(self, name, args, **env):
        """รันหนึ่งคำสั่ง เก็บ log และจดผลลง steps.tsv"""
        if self.stopped:
            return self.out / 'logs' / f'{name}.log'
        perf.phase(f'{name}: เริ่ม')
        started, log = time.perf_counter(), self.out / 'logs' / f'{name}.log'
        with open(log, 'wb') as f:
            code = subprocess.run([perf.tool(args[0]), *args[1:]], cwd=ROOT, stdout=f, stderr=subprocess.STDOUT,
                                  env={**os.environ, 'PYTHONUTF8': '1', **env}).returncode
        seconds = time.perf_counter() - started
        with open(self.out / 'data/steps.tsv', 'a', encoding='utf-8') as f:
            f.write(f'{name}\t{code}\t{seconds:.0f}\n')
        perf.phase(f'{name}: {"ผ่าน" if not code else f"จบด้วยรหัส {code}"} ใน {seconds:.0f} วินาที')
        return log

    def vitest(self, name, script, workspace, *extra, **env):
        self.step(name, ['npm', 'run', script, '-w', workspace, '--', *extra, '--reporter=default',
                         '--reporter=json', f'--outputFile={self.out / "data" / name}.json'], **env)

    def keep(self, source, name):
        if (ROOT / source).exists():
            shutil.copytree(ROOT / source, self.out / name, dirs_exist_ok=True)

    def static(self):
        # ไม่ต่อฐานข้อมูล: prisma validate แค่ต้องมีตัวแปรให้ครบ
        url = 'postgresql://x@localhost/x'
        jobs = [('format-check', ['npm', 'run', 'format:check'], {}), ('lint', ['npm', 'run', 'lint'], {}),
                ('typecheck', ['npm', 'run', 'typecheck'], {}),
                ('db-validate', ['npm', 'run', 'db:validate'], {'DATABASE_URL': url, 'DIRECT_URL': url}),
                ('api-design', ['python', 'scripts/check-api-design.py'], {}),
                ('doc-links', ['python', 'scripts/check-doc-links.py'], {}),
                ('excel-addin', ['python', 'scripts/build-excel-addin.py', 'check'], {})]
        for name, args, env in jobs:
            self.step(name, args, **env)
        self.step('build', ['npm', 'run', 'build'])

    def unit(self):
        # ทีละฝั่ง: Vitest ใช้ทุก core อยู่แล้ว รันพร้อมกันทำให้ worker หมดเวลาและ test ล้มโดยโค้ดไม่ผิด
        self.vitest('unit-client', 'test:coverage', 'app/client')
        self.vitest('unit-server', 'test:unit', 'app/server', '--coverage')
        self.keep('app/client/coverage', 'coverage-client')
        self.keep('app/server/coverage', 'coverage-server')

    def db(self):
        """ขั้นเดียวกับ job `db` ของ CI"""
        name = f'cmas-report-{os.getpid()}'
        try:
            url = perf.start_postgres(name)
            env = {'DATABASE_URL': url, 'DIRECT_URL': url}
            self.step('db-migrate', ['npm', 'run', 'db:migrate:deploy'], **env)
            self.step('db-drift', ['npx', 'prisma', 'migrate', 'diff', '--from-url', url,
                                   '--to-schema-datamodel', 'database/schema.prisma', '--exit-code'], **env)
            self.step('db-seed', ['npm', 'run', 'db:seed'], **env)
            self.step('db-seed-again', ['npm', 'run', 'db:seed'], **env)
            self.vitest('db-tests', 'test:db', 'app/server', CMAS_DB_TESTS='1', **env)
        finally:
            subprocess.run([perf.tool('docker'), 'rm', '-f', name], capture_output=True)

    def mutation(self):
        before = set((ROOT / 'app/server').glob('stryker-setup-*.js'))
        self.step('mutation', ['npm', 'run', 'test:mutation', '-w', 'app/server'])
        self.keep('app/server/reports/mutation', 'mutation-detail')
        # inPlace ของ Stryker ทิ้งไฟล์ชั่วคราวไว้บน Windows
        for file in set((ROOT / 'app/server').glob('stryker-setup-*.js')) - before:
            file.unlink()

    def playwright(self, *command, **env):
        self.step('e2e', [*command, '--', '--reporter=list,html,json'],
                  PLAYWRIGHT_HTML_OUTPUT_DIR=str(self.out / 'e2e-detail'), PLAYWRIGHT_HTML_OPEN='never',
                  PLAYWRIGHT_JSON_OUTPUT_NAME=str(self.out / 'data/e2e.json'), **env)

    def e2e(self):
        self.playwright('npm', 'run', 'test:e2e:local')
        self.keep('reports/journey', 'journey-detail')

    def online(self, groups, options):
        """กับฐานข้อมูลจริง: db อ่านอย่างเดียว · e2e กับ perf ลบข้อมูลที่ตัวเองสร้าง"""
        def stop(*_):
            # Ctrl+C ไปถึงสคริปต์ที่รันอยู่เอง: รอให้ลบข้อมูลทดสอบเสร็จ แล้วไม่เริ่มชุดถัดไป
            self.stopped = True
        signal.signal(signal.SIGINT, stop)
        url = perf.env_database_url()
        env = {'DATABASE_URL': url, 'DIRECT_URL': url}
        if 'db' in groups:
            schema = '--schema=database/schema.prisma'
            self.step('db-connect', ['npx', 'tsx', FLOW_DB, 'ping'], **env)
            self.step('db-migrate', ['npx', 'prisma', 'migrate', 'status', schema], **env)
            # ส่ง URL ผ่าน env: เครื่องหมาย & ใน URL ทำให้ npx.cmd บน Windows ตัดคำสั่ง และรหัสผ่านไม่ขึ้นใน process list
            self.step('db-drift', ['npx', 'prisma', 'migrate', 'diff', '--from-schema-datasource',
                                   'database/schema.prisma', '--to-schema-datamodel', 'database/schema.prisma',
                                   '--exit-code'], **env)
        if 'e2e' in groups:
            self.playwright('node', RUN_ONLINE, *options, E2E_TRAFFIC_DIR=str(self.out / 'journey-detail'))
        if 'perf' in groups:
            self.perf('env')

    def perf(self, db='docker'):
        """ทีละชุด: ชุดอื่นที่รันพร้อมกันจะทำให้เวลาที่วัดผิด"""
        for name, (_, script) in SPEED.items():
            log = self.step(name, ['npm', 'run', script, '--', '--db', db])
            found = log.exists() and re.search(r'รายงาน: (.+?)[\\/]report\.html',
                                               log.read_text(encoding='utf-8', errors='replace'))
            if found:
                self.keep(found[1], name)


# ── อ่านผล ────────────────────────────────────────────────────────────────

def read_log(out, name):
    path = out / 'logs' / f'{name}.log'
    return ANSI.sub('', path.read_text(encoding='utf-8', errors='replace')).strip() if path.exists() else ''


def area(path):
    """ส่วนของระบบที่ไฟล์ทดสอบอยู่: modules/scores, features/clos, lib"""
    parts = path.split('/')
    if parts[0] == 'src':
        parts = parts[1:]
    if len(parts) == 1:
        return 'ทั้งระบบ'
    return '/'.join(parts[:2]) if parts[0] in ('modules', 'features') else parts[0]


def vitest_cases(out, name):
    """[{group, file, name, status, ms, error}]"""
    path = out / 'data' / f'{name}.json'
    if not path.exists():
        return []
    cases = []
    for suite in json.loads(path.read_text(encoding='utf-8'))['testResults']:
        file = re.sub(r'^.*/app/(client|server)/', '', suite['name'].replace('\\', '/'))
        found = suite['assertionResults']
        if not found and suite['status'] == 'failed':
            found = [{'ancestorTitles': [], 'title': '(ไฟล์โหลดไม่ได้)', 'status': 'failed',
                      'failureMessages': [suite.get('message', '')]}]
        cases += [{'group': area(file), 'file': file, 'name': ' › '.join([*c['ancestorTitles'], c['title']]),
                   'status': c['status'], 'ms': c.get('duration') or 0,
                   'error': '\n'.join(c.get('failureMessages') or [])} for c in found]
    return cases


def playwright_cases(out):
    path = out / 'data/e2e.json'
    if not path.exists():
        return []
    cases, data = [], json.loads(path.read_text(encoding='utf-8'))

    def walk(suite, file, trail):
        for spec in suite.get('specs', []):
            for t in spec['tests']:
                last = t['results'][-1] if t['results'] else {}
                cases.append({
                    'group': E2E_AREAS.get(Path(file).name.removesuffix('.spec.ts'), file), 'file': file,
                    'name': ' › '.join([*trail, spec['title']])
                            + ('' if t['projectName'] == 'chromium' else f' [{t["projectName"]}]'),
                    'status': {'expected': 'passed', 'unexpected': 'failed'}.get(t['status'], t['status']),
                    'ms': last.get('duration', 0),
                    'error': '\n'.join(e.get('message', '') for e in last.get('errors', []))})
        for sub in suite.get('suites', []):
            walk(sub, file, [*trail, sub['title']])

    for top in data['suites']:
        walk(top, top['file'], [])
    cases += [{'group': 'Playwright', 'file': 'Playwright', 'name': 'ชุดทดสอบเริ่มไม่ได้', 'status': 'failed',
               'ms': 0, 'error': e.get('message', '')} for e in data.get('errors', [])]
    return cases


def journey_calls(out):
    return [c for f in sorted((out / 'journey-detail').glob('*.json'))
            for c in json.loads(f.read_text(encoding='utf-8'))]


def step_times(calls):
    """เวลาของทุกคำขอ แยกตามขั้น"""
    steps = {}
    for c in calls:
        times = steps.setdefault(c['step'], [])
        if c['ms'] >= 0:  # -1 = เบราว์เซอร์ไม่ได้บอกเวลา
            times.append(c['ms'])
    return steps


def tally(cases):
    good, bad = (sum(c['status'] == s for c in cases) for s in ('passed', 'failed'))
    return good, bad, len(cases) - good - bad


def details(title, body, bad=False):
    return (f'<details{" open" if bad else ""}><summary>{esc(title)}'
            + (' <span class="bad">ไม่ผ่าน</span>' if bad else '') + f'</summary>{body}</details>')


def wrap(table):
    """ข้อความยาวขึ้นบรรทัดใหม่ แทนการเลื่อนข้าง"""
    return table.replace('class="scroll"', 'class="scroll wrap"')


# ── รายงานของแต่ละชุด ──────────────────────────────────────────────────────

class Book:
    def __init__(self, out, owner, reviewer):
        self.out, self.owner, self.reviewer, self.index = out, owner, reviewer, []
        self.meta = json.loads((out / 'data/meta.json').read_text(encoding='utf-8'))
        self.online = self.meta.get('online', False)
        self.labels = {**CHECKS, 'db-migrate': 'Migration ครบ'} if self.online else CHECKS
        with open(out / 'data/steps.tsv', encoding='utf-8', newline='') as f:
            self.steps = {name: (int(code), int(sec)) for name, code, sec in csv.reader(f, delimiter='\t')}

    def add(self, key, title, slices, unit, seconds, page='report.html'):
        """หนึ่งแถวในสารบัญ · slices = (ผ่าน, ไม่ผ่าน, อื่นๆ)"""
        self.index.append({'key': key, 'title': title, 'link': f'{key}/{page}', 'counts': slices,
                           'unit': unit, 'seconds': seconds, 'pass': not slices[1] and slices[0] > 0})

    def write(self, key, title, heads, counts, unit, findings, sections, other='ข้าม', db=None):
        folder = self.out / key
        folder.mkdir(exist_ok=True)
        purpose, criteria, method, limits, *environment = heads
        meta = {**self.meta, 'db': db or 'ไม่ใช้'}
        report.write_formal({
            'title': title, 'back': '../index.html',
            'facts': report.facts(meta, purpose, criteria, method, limits, self.owner, self.reviewer,
                                  environment),
            'summary': report.verdict_slices(*counts, other_name=other), 'unit': unit, 'findings': findings,
        }, sections, folder)

    def broken(self, key, short, title):
        """ชุดที่รันแล้วแต่ไม่มีผลให้อ่าน: แสดง log แทน ไม่หายไปเงียบๆ"""
        code, seconds = self.steps[key]
        self.write(key, title, ('ตรวจว่าระบบทำงานถูกต้อง', 'ทุกเคสต้องผ่าน', 'รันชุดทดสอบอัตโนมัติ', '—'),
                   (0, 1), 'ชุด', [f'ชุดทดสอบหยุดก่อนได้ผล (รหัส {code}) ดูสาเหตุใน log ด้านล่าง'],
                   [{'title': 'Log', 'html': f'<pre>{esc(read_log(self.out, key)[-8000:])}</pre>'}])
        self.add(key, short, (0, 1, 0), 'ชุด', seconds)

    def case_sections(self, cases, folder):
        """กราฟและรายการที่ชุดทดสอบแบบเคสใช้ร่วมกัน"""
        folder.mkdir(exist_ok=True)
        groups = {}
        for c in cases:
            groups.setdefault(c['group'], []).append(c)
        ranked = sorted(groups.items(), key=lambda g: -len(g[1]))
        report.chart_pie(report.top_slices([(g, len(c)) for g, c in ranked]), 'เคส', folder, '1-areas.png')
        times = sorted(max(c['ms'], 1) for c in cases)
        fig, ax = plt.subplots(figsize=(9.6, 3.6), layout='constrained')
        ax.plot(range(1, len(times) + 1), times, color=report.BLUE, lw=2, marker='o' if len(times) < 80 else None,
                ms=5, mec='white', mew=0.8)
        ax.annotate(report.fmt(times[-1]), (len(times), times[-1]), xytext=(-8, 0),
                    textcoords='offset points', ha='right', va='center')
        ax.set_yscale('log')
        ax.set(xlabel='เคส เรียงจากเร็วที่สุดไปช้าที่สุด', ylabel='เวลา (ms, สเกล log)', xlim=(1, None))
        ax.xaxis.get_major_locator().set_params(integer=True)
        report.tidy(ax)
        report.save(fig, folder, '2-times.png')

        slow = sorted(cases, key=lambda c: -c['ms'])[:10]
        failed = [c for c in cases if c['status'] == 'failed']
        words = {'passed': 'ผ่าน', 'failed': '✕ ไม่ผ่าน'}
        sections = [
            {'title': 'ทดสอบส่วนไหนบ้าง', 'img': '1-areas.png', 'caption': 'จำนวนเคสของแต่ละส่วนของระบบ',
             'tableCaption': 'จำนวนเคสและผลของแต่ละส่วน',
             'table': report.table(['ส่วน', 'เคส', 'ผ่าน', 'ไม่ผ่าน', 'ข้าม', 'เวลารวม'],
                                   [[g, len(c), *tally(c), f'{sum(x["ms"] for x in c) / 1000:,.1f} วินาที']
                                    for g, c in ranked])},
            {'title': 'เวลาของแต่ละเคส', 'img': '2-times.png',
             'note': 'เส้นที่พุ่งขึ้นทางขวาคือเคสส่วนน้อยที่ช้ากว่าเคสอื่นมาก · เคสที่เร็วกว่า 1 ms แสดงที่ 1 ms',
             'caption': 'เวลาของทุกเคส เรียงจากน้อยไปมาก', 'tableCaption': '10 เคสที่ช้าที่สุด',
             'table': wrap(report.table(['เคส', 'เวลา'], [[c['name'], report.fmt(c['ms'])] for c in slow]))}]
        if failed:
            sections.insert(0, {'title': 'เคสที่ไม่ผ่าน', 'html': ''.join(
                f'<h3>{esc(c["name"])}</h3><p>{esc(c["file"])}</p><pre>{esc(ANSI.sub("", c["error"]))}</pre>'
                for c in failed)})
        listing = {'title': 'ผลของทุกเคส', 'note': 'กดชื่อส่วนเพื่อดูรายการเคส', 'html': ''.join(
            details(f'{g} · ผ่าน {tally(c)[0]} จาก {len(c)} เคส',
                    wrap(report.table(['เคส', 'ผล', 'เวลา'],
                                      [[x['name'], words.get(x['status'], 'ข้าม'), report.fmt(x['ms'])] for x in c])),
                    tally(c)[1] > 0) for g, c in ranked)}
        return sections, listing

    def cases(self, key, short, title, cases, heads, extra=(), db=None, last=(), notes=()):
        """extra = หัวข้อเฉพาะของชุดนี้ แทรกก่อนรายการทุกเคส · last = ต่อท้าย เลขหัวข้ออื่นจึงไม่เลื่อน"""
        if key not in self.steps:
            return
        if not cases:
            return self.broken(key, short, title)
        code, seconds = self.steps[key]
        sections, listing = self.case_sections(cases, self.out / key)
        good, bad, skipped = tally(cases)
        slowest = max(cases, key=lambda c: c['ms'])
        found = [f'ผ่าน {good:,} จาก {len(cases):,} เคส ใช้เวลาทั้งชุด {seconds} วินาที']
        if bad:
            found.append(f'ไม่ผ่าน {bad} เคส ดูสาเหตุในหัวข้อที่ 2')
        found += [f'ข้าม: {c["name"]}' for c in cases if c['status'] not in ('passed', 'failed')][:5]
        if code and not bad:
            found.append(f'เคสที่ได้รันผ่านทั้งหมด แต่คำสั่งจบด้วยรหัส {code} บางไฟล์อาจไม่ได้รัน ดู logs/{key}.log')
        found.append(f'เคสที่ช้าที่สุดใช้ {report.fmt(slowest["ms"])}: {slowest["name"]}')
        self.write(key, title, heads, (good, bad, skipped), 'เคส', [*found, *notes], [*sections, *extra, listing, *last], db=db)
        self.add(key, short, (good, bad + bool(code and not bad), skipped), 'เคส', seconds)

    def coverage(self, key, source):
        path = self.out / source / 'coverage-summary.json'
        if not path.exists():
            return []
        total = json.loads(path.read_text(encoding='utf-8'))['total']
        parts = [(label, total[k]) for k, label in (('lines', 'บรรทัด'), ('statements', 'คำสั่ง'),
                                                    ('functions', 'ฟังก์ชัน'), ('branches', 'ทางแยก'))]
        folder = self.out / key
        folder.mkdir(exist_ok=True)
        fig, axes = plt.subplots(1, 4, figsize=(9.6, 2.8), layout='constrained')
        for ax, (label, t) in zip(axes, parts):
            wedges, _ = ax.pie([t['covered'], t['total'] - t['covered']], colors=[report.BLUE, report.AXIS],
                               startangle=90, counterclock=False, wedgeprops={'edgecolor': 'white', 'linewidth': 2})
            ax.set_title(label, loc='center')
            ax.text(0, -1.25, f'{t["pct"]:.1f}%', ha='center', va='top', fontsize=13)
        fig.legend(wedges, ['ถูกทดสอบ', 'ยังไม่ถูกทดสอบ'], loc='outside upper right', ncols=2)
        report.save(fig, folder, '3-coverage.png')
        return [{'title': 'โค้ดที่ถูกทดสอบ (coverage)', 'img': '3-coverage.png',
                 'note': 'นับเฉพาะ unit test ไม่รวมส่วนที่ชุดฐานข้อมูลและ E2E ทดสอบ',
                 'caption': 'สัดส่วนโค้ดที่ unit test ทำงานผ่าน', 'tableCaption': 'จำนวนที่ถูกทดสอบ',
                 'table': report.table(['', 'ถูกทดสอบ', 'ทั้งหมด', 'ร้อยละ'],
                                       [[n, f'{t["covered"]:,}', f'{t["total"]:,}', f'{t["pct"]}%'] for n, t in parts]),
                 'html': f'<p><a href="../{source}/index.html">ดูรายไฟล์ว่าบรรทัดไหนยังไม่ถูกทดสอบ</a></p>'}]

    def static(self):
        names = [k for k in CHECKS if k in self.steps]
        if not names:
            return
        folder = self.out / 'static'
        folder.mkdir(exist_ok=True)
        good = sum(not self.steps[k][0] for k in names)
        fig, ax = plt.subplots(figsize=(9.6, 4), layout='constrained')
        seconds = [self.steps[k][1] for k in names]
        report.line(ax, range(len(names)), seconds, report.BLUE)
        report.point_labels(ax, seconds, str)
        report.name_ticks(ax, [self.labels[k] for k in names])
        report.tidy(ax)
        ax.set(ylabel='วินาที', ylim=(0, max(*seconds, 1) * 1.18))
        report.save(fig, folder, '1-seconds.png')
        found = [f'ผ่าน {good} จาก {len(names)} รายการ']
        for k in names:
            if self.steps[k][0]:
                found.append(f'{self.labels[k]} ไม่ผ่าน' + (self.untracked_only() if k == 'format-check' else ''))
        self.write('static', 'รายงานการตรวจฐานข้อมูล' if self.online else 'รายงานการตรวจโค้ด การ build และฐานข้อมูล', (
            'ตรวจว่าต่อฐานข้อมูลได้ และโครงสร้างตรงกับโค้ด (อ่านอย่างเดียว)' if self.online else
            'ตรวจคุณภาพโค้ด และตรวจว่า build กับสร้างฐานข้อมูลจากศูนย์ได้', 'ทุกคำสั่งต้องจบโดยไม่มีข้อผิดพลาด',
            'รันคำสั่งเดียวกับ CI แล้วดูรหัสจบของแต่ละคำสั่ง', 'ไม่ได้ทดสอบการทำงานของหน้าจอหรือ API'),
            (good, len(names) - good), 'รายการ', found, [
                {'title': 'เวลาของแต่ละรายการ', 'img': '1-seconds.png',
                 'note': 'เส้นช่วยเทียบระหว่างรายการ ไม่ได้แสดงลำดับเวลา',
                 'caption': 'เวลาที่ใช้ตรวจแต่ละรายการ (วินาที)'},
                {'title': 'ผลของแต่ละรายการ', 'note': 'กดชื่อรายการเพื่อดูข้อความจากคำสั่ง', 'html': ''.join(
                    details(f'{self.labels[k]} · {"ผ่าน" if not self.steps[k][0] else f"รหัส {self.steps[k][0]}"}',
                            f'<pre>{esc(read_log(self.out, k)[-6000:]) or "(ไม่มีข้อความ)"}</pre>',
                            self.steps[k][0] != 0) for k in names)}],
            db=self.meta['db'] if 'db-migrate' in names else None)
        self.add('static', 'ตรวจฐานข้อมูล' if self.online else 'ตรวจโค้ด build และฐานข้อมูล', (good, len(names) - good, 0), 'รายการ', sum(seconds))

    def untracked_only(self):
        """Prettier ตรวจทุกไฟล์ในเครื่อง: บอกให้ชัดเมื่อไฟล์ที่ผิดไม่ได้อยู่ในโปรเจกต์"""
        files = [f for f in re.findall(r'^\[warn\] (.+)$', read_log(self.out, 'format-check'), re.M)
                 if (ROOT / f).is_file()]
        if not files:
            return ''
        tracked = perf.run([perf.tool('git'), 'ls-files', '--', *files]).split('\n')
        outside = [f for f in files if f not in tracked]
        return (' เฉพาะไฟล์ที่ไม่ได้อยู่ใน git จึงไม่กระทบโค้ดของแอป: ' + ', '.join(outside)
                if len(outside) == len(files) else ': ' + ', '.join(files[:5]))

    def mutation(self):
        if 'mutation' not in self.steps:
            return
        title, short = 'รายงาน mutation test', 'Mutation test'
        page = self.out / 'mutation-detail/index.html'
        text = page.read_text(encoding='utf-8') if page.exists() else ''
        at = text.rfind('app.report = ')
        if at < 0:
            return self.broken('mutation', short, title)
        # Stryker แยก < ออกเป็นสองสตริง ("<"+"...") กันปิดแท็ก script ก่อนเวลา
        data = json.JSONDecoder().raw_decode(text[at + len('app.report = '):].replace('<"+"', '<'))[0]
        config = json.loads((ROOT / 'app/server/stryker.config.json').read_text(encoding='utf-8'))
        floor, rows = config['thresholds']['break'], []
        for file, info in data['files'].items():
            count = {}
            for m in info['mutants']:
                count[m['status']] = count.get(m['status'], 0) + 1
            caught = count.get('Killed', 0) + count.get('Timeout', 0)
            missed = count.get('Survived', 0) + count.get('NoCoverage', 0)
            if caught + missed:
                rows.append({'name': file.removeprefix('src/lib/'), 'caught': caught, 'missed': missed,
                             'uncovered': count.get('NoCoverage', 0), 'score': caught / (caught + missed) * 100})
        rows.sort(key=lambda r: r['score'])
        caught, uncovered = (sum(r[k] for r in rows) for k in ('caught', 'uncovered'))
        missed = sum(r['missed'] for r in rows) - uncovered
        score = caught / (caught + missed + uncovered) * 100
        code, seconds = self.steps['mutation']
        folder = self.out / 'mutation'
        folder.mkdir(exist_ok=True)
        fig, ax = plt.subplots(figsize=(9.6, 4.6), layout='constrained')
        report.line(ax, range(len(rows)), [r['score'] for r in rows], report.BLUE)
        report.point_labels(ax, [r['score'] for r in rows], '{:.0f}'.format)
        report.limit_line(ax, floor, len(rows) - 0.55, f'เกณฑ์ {floor}% (คิดรวมทุกไฟล์)', ha='right')
        report.name_ticks(ax, [r['name'] for r in rows])
        report.tidy(ax)
        ax.set(ylim=(0, 112), ylabel='จุดที่ test จับได้ (%)')
        report.save(fig, folder, '1-files.png')
        report.write_formal({
            'title': title, 'back': '../index.html',
            'facts': report.facts(
                {**self.meta, 'db': 'ไม่ใช้'},
                'วัดคุณภาพของ test: แก้โค้ดให้ผิดทีละจุด แล้วดูว่ามี test ไหนจับได้',
                f'จับได้อย่างน้อย {floor}% ของจุดที่แก้ทั้งหมด',
                'Stryker แก้โค้ดใน app/server/src/lib แล้วรัน unit test ที่เกี่ยวข้องทุกครั้ง',
                ['ครอบคลุมเฉพาะส่วนคำนวณและฟังก์ชันกลาง (src/lib) ไม่รวมทั้งระบบ',
                 'บางจุดที่แก้แล้วผลลัพธ์ไม่เปลี่ยน จึงไม่มี test ใดจับได้'], self.owner, self.reviewer),
            'summary': [('test จับได้', caught, report.BLUE), ('test จับไม่ได้', missed, report.RED),
                        ('ไม่มี test ผ่านจุดนั้น', uncovered, report.AXIS)],
            'unit': 'จุด',
            'findings': [f'test จับได้ {score:.2f}% {"สูงกว่า" if score >= floor else "ต่ำกว่า"}เกณฑ์ {floor}%',
                         f'ไฟล์ที่จับได้น้อยที่สุดคือ {rows[0]["name"]} {rows[0]["score"]:.0f}%',
                         f'ใช้เวลา {seconds / 60:.0f} นาที']}, [
            {'title': 'ผลของแต่ละไฟล์', 'img': '1-files.png', 'note': 'เรียงจากน้อยไปมาก จุดยิ่งสูงยิ่งดี',
             'caption': 'ร้อยละของจุดที่ test จับได้ แยกตามไฟล์', 'tableCaption': 'ผลของแต่ละไฟล์',
             'table': report.table(['ไฟล์', 'จับได้', 'จับไม่ได้', 'ไม่มี test ผ่าน', 'ร้อยละ'],
                                   [[r['name'], r['caught'], r['missed'] - r['uncovered'], r['uncovered'],
                                     f'{r["score"]:.1f}%'] for r in rows]),
             'html': '<p><a href="../mutation-detail/index.html">ดูทุกจุดที่แก้ พร้อมโค้ด (หน้าของ Stryker)</a></p>'}],
            folder)
        self.add('mutation', short, (caught, missed + uncovered, 0), 'จุด', seconds)
        # ตัดสินด้วยเกณฑ์ ไม่ใช่ต้องจับได้ครบทุกจุด
        self.index[-1].update({'pass': not code and score >= floor, 'text': f'จับได้ {score:.1f}% (เกณฑ์ {floor}%)'})

    def journey(self):
        calls = journey_calls(self.out)
        if not calls:
            return []
        folder, kinds = self.out / 'e2e', {}
        folder.mkdir(exist_ok=True)
        for c in calls:
            kinds[c['status']] = kinds.get(c['status'], 0) + 1
        words = {200: 'สำเร็จ', 201: 'สร้างแล้ว', 204: 'สำเร็จ ไม่มีข้อมูลตอบ', 304: 'ไม่เปลี่ยนแปลง',
                 400: 'ข้อมูลไม่ถูกต้อง', 401: 'ยังไม่เข้าสู่ระบบ', 403: 'ไม่มีสิทธิ์', 404: 'ไม่พบ',
                 409: 'ข้อมูลชนกัน', 422: 'ข้อมูลไม่ผ่านเงื่อนไข'}
        report.chart_pie(report.top_slices([(f'{s} {words.get(s, "")}'.strip(), n) for s, n in kinds.items()]),
                         'คำขอ', folder, '3-status.png')
        steps = step_times(calls)
        middle = {s: perf.percentile(ms, 50) for s, ms in steps.items() if ms}
        fig, ax = plt.subplots(figsize=(9.6, 3.6), layout='constrained')
        report.line(ax, range(1, len(middle) + 1), list(middle.values()), report.BLUE)
        ax.set(xlabel='ขั้นที่ (เรียงตามลำดับการใช้งาน ชื่อขั้นอยู่ในตาราง)', ylabel='มัธยฐาน (ms)', ylim=(0, None))
        ax.set_xticks(range(1, len(middle) + 1))
        report.tidy(ax)
        report.save(fig, folder, '4-calls.png')
        return [
            {'title': 'คำตอบของ API ระหว่างใช้งานจริง', 'img': '3-status.png',
             'note': f'จากเคส journey ที่กรอกทุกฟอร์มตั้งแต่ต้นจนจบ {len(steps)} ขั้น · 401 ก่อนเข้าสู่ระบบ '
                     'และคำขอที่ตั้งใจส่งผิดเป็นส่วนหนึ่งของการทดสอบ',
             'caption': f'รหัสสถานะของ {len(calls)} คำขอ',
             'html': '<p><a href="../journey-detail/report.html">ดูข้อมูลที่ส่งและตอบกลับของทุกคำขอ</a></p>'},
            {'title': 'เวลาตอบของแต่ละขั้น', 'img': '4-calls.png',
             'caption': 'มัธยฐานของเวลาตอบต่อคำขอ ในแต่ละขั้นของเคส journey',
             'tableCaption': 'จำนวนคำขอและเวลาตอบของแต่ละขั้น',
             'table': wrap(report.table(['ขั้น', 'คำขอที่จับเวลาได้', 'มัธยฐาน', 'ช้าที่สุด'],
                                        [[s, len(steps[s]), report.fmt(v), report.fmt(max(steps[s]))]
                                         for s, v in middle.items()]))}]

    def compare(self, cases):
        """online เทียบกับ local ทีละเคสและทีละขั้น · คืน (ข้อค้นพบ, หัวข้อ)"""
        title, local = 'เทียบกับ local', compare_local.local_of(self.out, 'e2e')
        if not local:
            return [], [{'title': title, 'note': 'ยังไม่มีผล local ให้เทียบ: รัน npm run test:report -- --only e2e '
                                             'หนึ่งครั้ง แล้วรัน online ใหม่'}]
        folder, meta = self.out / 'e2e', json.loads((local / 'data/meta.json').read_text(encoding='utf-8'))
        folder.mkdir(exist_ok=True)

        def times(ms, base):
            return f'{ms / base:.1f} เท่า' if base else '—'

        def result(c):
            return '—' if not c else {'passed': 'ผ่าน', 'failed': '✕ ไม่ผ่าน'}.get(c['status'], 'ข้าม')
        before = {c['name']: c for c in playwright_cases(local)}
        rows = []
        for c in cases:
            b = before.get(c['name'])
            rows.append([c['name'], result(b), result(c), report.fmt(b['ms']) if b else '—',
                         report.fmt(c['ms']), times(c['ms'], b and b['ms'])])
        here, there = ({s: perf.percentile(ms, 50) for s, ms in step_times(journey_calls(d)).items() if ms}
                       for d in (local, self.out))
        both = [s for s in there if s in here]
        found = []
        out = [{'title': title,
                'note': f'local คือรอบ {report.thai_when(meta["startedAt"])} ที่ {report.commit_of(meta)} · '
                        'เคสและขั้นเดียวกัน ต่างกันที่ปลายทาง',
                'html': wrap(report.table(['เคส', 'ผล local', 'ผล online', 'เวลา local', 'เวลา online', 'online / local'],
                                          rows))}]
        if both:
            ratio = perf.percentile([there[s] / max(here[s], 1) for s in both], 50)
            found = [f'เวลาตอบต่อคำขอของ online เป็น {ratio:.1f} เท่าของ local (มัธยฐานของ {len(both)} ขั้น) '
                     f'ดูหัวข้อ "{title}"']
            fig, ax = plt.subplots(figsize=(9.6, 3.8), layout='constrained')
            xs = range(1, len(both) + 1)
            report.line(ax, xs, [here[s] for s in both], report.BLUE, 'local')
            report.line(ax, xs, [there[s] for s in both], report.ORANGE, 'online')
            ax.set(xlabel='ขั้นที่ (เรียงตามลำดับการใช้งาน ชื่อขั้นอยู่ในตาราง)', ylabel='มัธยฐาน (ms)', ylim=(0, None))
            ax.set_xticks(xs)
            ax.legend(loc='upper left', bbox_to_anchor=(0, 1.14), ncols=2)
            report.tidy(ax)
            report.save(fig, folder, '5-compare.png')
            out[0].update({'img': '5-compare.png', 'caption': 'มัธยฐานของเวลาตอบต่อคำขอในแต่ละขั้น local เทียบกับ online',
                           'tableCaption': 'มัธยฐานของแต่ละขั้น local เทียบกับ online',
                           'table': wrap(report.table(['ขั้น', 'local', 'online', 'online / local'],
                                                      [[s, report.fmt(here[s]), report.fmt(there[s]),
                                                        times(there[s], here[s])] for s in both]))})
        return found, out

    def rebuild_speed(self, key):
        """รายงานความเร็วสร้างด้วยสคริปต์ของตัวเอง แล้วเติมลิงก์กลับ"""
        folder = self.out / key
        file, *args = {'perf-api': ['perf-report.py', folder], 'perf-my': ['perf-my-tests.py', '--from', folder],
                       'perf-pages': ['perf-pages.py', '--from', folder],
                       'perf-flow': ['perf-workflow.py', '--from', folder]}[key]
        perf.run([sys.executable, str(ROOT / 'test/performance' / file), *map(str, args),
                  '--owner', self.owner, '--reviewer', self.reviewer])
        page = folder / 'report.html'
        page.write_text(page.read_text(encoding='utf-8').replace(
            '</head><body>', '</head><body><nav><a href="../index.html">← รายงานทั้งหมด</a></nav>', 1),
            encoding='utf-8')

    def speed(self):
        ready = [k for k in SPEED if k in self.steps and (self.out / k / 'summary.json').exists()]
        with ThreadPoolExecutor(4) as pool:
            list(pool.map(self.rebuild_speed, ready))
        for key, (short, _) in SPEED.items():
            if key not in self.steps:
                continue
            folder, (code, seconds) = self.out / key, self.steps[key]
            if key not in ready:
                self.broken(key, short, f'รายงาน{short}')
                continue
            data = json.loads((folder / 'summary.json').read_text(encoding='utf-8'))
            if key == 'perf-pages':
                results = [max(r['first']['p95'], r['reload']['p95']) < 2000 for r in data['pages']]
                lost, unit = len(data.get('broken', [])), 'หน้า'
            else:
                results, lost, unit = [r['pass'] for r in data['nfr']], 0, 'รายการ'
            self.add(key, short, (sum(results), results.count(False), lost), unit, seconds)
            if code:  # รวมเหตุอื่นที่ไม่ใช่เกณฑ์เวลา เช่น N+1 หรือขั้นที่ล้ม
                self.index[-1]['pass'] = False

    def against_local(self):
        """หน้าแรกของ online: อะไรเสีย ที่ไหน เพราะอะไร · คืน (ข้อค้นพบ, หัวข้อ, ผล local ต่อรายงาน)"""
        ping = read_log(self.out, 'db-connect')
        found = re.search(r'"rttMs":\s*([\d.]+)', ping)
        rtt = float(found[1]) if found else None
        broken, timed, suites = compare_local.diagnose(self.out, compare_local.KEYS, self.labels, PATHS, rtt)
        names = {'e2e': 'E2E', **{k: 'ตรวจฐานข้อมูล' for k in ONLINE_GROUPS['db']},
                 **{k: short for k, (short, _) in SPEED.items()}}
        words = {True: '✓ ผ่าน', False: '✕ ไม่ผ่าน', None: '—'}

        def row(b):
            page = 'static' if b['key'] in ONLINE_GROUPS['db'] else b['key']
            why = '<br>'.join(esc(x) for x in (b['verdict'], *b['reasons']))
            return (f'<tr><td><a href="{page}/report.html">{esc(names[b["key"]])}</a><br>{esc(b["name"])}</td>'
                    f'<td>{esc(b["where"])}</td>'
                    + ''.join(f'<td{" class=bad" if x is False else ""}>{words[x]}</td>' for x in (b['local'], b['ok']))
                    + f'<td>{why}</td></tr>')
        now = [b for b in broken if b['ok'] is False]
        only = [b for b in now if b['local']]
        both = [b for b in now if b['local'] is False]
        findings = [f'เสียเฉพาะ online {len(only)} รายการ · เสียทั้งสองที่ {len(both)} · '
                    f'ไม่มีผล local ให้เทียบ {len(now) - len(only) - len(both)}'
                    if now else 'ไม่มีรายการที่เสียใน online']
        if rtt:
            findings.append(f'ไป–กลับฐานข้อมูล {rtt:.0f} ms ต่อหนึ่ง query (มัธยฐาน 15 ครั้ง)')
        old = {k: v['when'] for k, v in suites.items() if v['when']}
        if any(m['commit'] != self.meta['commit'] or m['dirty'] or self.meta['dirty'] for m in old.values()):
            findings.append('โค้ดของรอบ local ที่ใช้เทียบอาจไม่ตรงกับรอบนี้ ผลที่ต่างกันอาจมาจากโค้ด: ' + ' · '.join(
                dict.fromkeys(report.commit_of(m) for m in old.values())))
        missing = [names[k] for k in suites if k != 'db-connect' and k not in old]
        if missing:
            findings.append('ยังไม่มีผล local ของ: ' + ', '.join(dict.fromkeys(missing)) + ' (รัน npm run test:report)')
        diagnosis = {'title': 'อะไรเสีย ที่ไหน เพราะอะไร',
                     'note': 'รายการเดียวกันรันสองที่ ต่างกันแค่ปลายทาง: เสียทั้งสองที่คือโค้ดหรือเกณฑ์ '
                             'เสียเฉพาะ online คือฐานข้อมูล เครือข่าย หรือการตั้งค่า'}
        if broken:
            diagnosis['html'] = ('<div class="scroll wrap why"><table><tr><th>อะไรเสีย</th><th>ที่ไหน</th><th>local</th>'
                                 '<th>online</th><th>เพราะอะไร</th></tr>' + ''.join(map(row, broken)) + '</table></div>')
        else:
            diagnosis['note'] = 'ทุกรายการผ่านทั้ง local และ online'
        sections = [diagnosis]
        if timed:
            panels = []
            for key in dict.fromkeys(t['key'] for t in timed):
                part = [t for t in timed if t['key'] == key]
                xs = range(1, len(part) + 1)
                panels.append((names[key], [(side, color, xs, [t[side] / t['limit'] * 100 for t in part])
                                            for side, color in (('local', report.BLUE), ('online', report.ORANGE))]))
            report.chart_panels(panels, self.out / 'data', 'speed.png', 'ลำดับรายการ (ชื่ออยู่ในตาราง)',
                                'p95 คิดเป็น % ของเกณฑ์', cols=min(2, len(panels)))
            count, table = {}, []
            for t in timed:
                count[t['key']] = count.get(t['key'], 0) + 1
                table.append([f'{names[t["key"]]} {count[t["key"]]}. {t["name"]}', report.fmt(t['local']),
                              report.fmt(t['online']), f'{t["online"] / t["local"]:.1f} เท่า',
                              f'< {report.fmt(t["limit"])}', report.verdict(t['ok'])])
            sections.append({
                'title': 'ความเร็ว local เทียบกับ online', 'img': 'data/speed.png',
                'note': 'เกิน 100% คือไม่ผ่านเกณฑ์ · แกนตั้งของแต่ละช่องไม่เท่ากัน',
                'caption': 'p95 ของทุกรายการที่วัดทั้งสองที่', 'tableCaption': 'p95 ของแต่ละรายการ local เทียบกับ online',
                'table': wrap(report.table(['รายการ', 'local', 'online', 'online / local', 'เกณฑ์', 'ผล online'], table))})
        here, there = {}, {}
        for key, v in suites.items():
            page = 'static' if key in ONLINE_GROUPS['db'] else key
            here.setdefault(page, []).extend(v['local'])
            there.setdefault(page, []).extend(v['online'])

        def score(oks):
            return f'ผ่าน {oks.count(True)} จาก {len(oks)} รายการ' if oks else '—'
        # นับรวมรายการที่รันไม่สำเร็จและ N+1 ซึ่งเลขของรายงานแต่ละชุดไม่ได้นับ
        for r in self.index:
            r['text'] = score(there.get(r['key'], []))
        return findings, sections, {k: score(v) for k, v in here.items()}

    def contents(self):
        rows, suites = self.index, len(self.index)
        good = sum(r['pass'] for r in rows)
        data = self.out / 'data'
        cases = [(r['title'], sum(r['counts'])) for r in rows if r['unit'] == 'เคส']
        if cases:
            report.chart_pie(report.top_slices(cases), 'เคส', data, 'cases.png')
        fig, ax = plt.subplots(figsize=(9.6, 4.4), layout='constrained')
        minutes = [r['seconds'] / 60 for r in rows]
        report.line(ax, range(suites), minutes, report.BLUE)
        report.point_labels(ax, minutes, '{:.1f}'.format)
        report.name_ticks(ax, [r['title'] for r in rows])
        report.tidy(ax)
        ax.set(ylabel='นาที', ylim=(0, max(*minutes, 1) * 1.18))
        report.save(fig, data, 'minutes.png')

        def text(r):
            a, b, c = r['counts']
            return r.get('text') or (f'ผ่าน {a:,} จาก {a + b + c:,} {r["unit"]}' + (f' · ข้าม {c}' if c else ''))
        found, compared, beside = self.against_local() if self.online else ([], [], {})
        listing = ('<table><tr><th>รายงาน</th>' + ('<th>local (รายการเดียวกัน)</th>' if self.online else '')
                   + '<th>ผล</th><th>สถานะ</th></tr>') + ''.join(
            f'<tr><td><a href="{r["link"]}">{esc(r["title"])}</a></td>'
            + (f'<td>{beside.get(r["key"], "—")}</td>' if self.online else '') + f'<td>{esc(text(r))}</td>'
            f'<td{"" if r["pass"] else " class=bad"}>{report.verdict(r["pass"])}</td></tr>' for r in rows) + '</table>'
        sections = [*compared, {'title': 'รายงานแต่ละชุด', 'note': 'กดชื่อเพื่อเปิดรายงาน', 'html': listing}]
        if cases:
            sections.append({'title': 'จำนวนเคสของแต่ละชุด', 'img': 'data/cases.png',
                             'caption': f'เคสทดสอบความถูกต้อง รวม {sum(n for _, n in cases):,} เคส'})
        sections.append({'title': 'เวลาที่ใช้', 'img': 'data/minutes.png',
                         'note': 'เส้นช่วยเทียบระหว่างชุด ไม่ได้แสดงลำดับเวลา',
                         'caption': 'เวลาที่ใช้รันแต่ละชุด (นาที)'})
        report.write_formal({
            'title': 'รายงานผลการทดสอบระบบผ่านอินเทอร์เน็ต' if self.online else 'รายงานผลการทดสอบระบบทั้งหมด',
            'facts': report.facts(
                self.meta, *(('ตรวจว่าระบบทำงานถูกต้องและเร็วพอเมื่อฐานข้อมูลหรือเว็บอยู่บนอินเทอร์เน็ต และหาว่าอะไรต่างจาก local',
                              'ทุกเคสต้องผ่าน และความเร็วต้องเป็นไปตาม NFR-01 ถึง NFR-03')
                             if self.online else
                             ('รวมผลทดสอบทุกชุดของระบบ ทั้งความถูกต้องและความเร็ว',
                              'ทุกเคสต้องผ่าน และความเร็วต้องเป็นไปตาม NFR-01 ถึง NFR-03')),
                'รันด้วยสคริปต์ทดสอบของโปรเจกต์ '
                f'({"npm run test:online" if self.online else "npm run test:report"})',
                ['เบราว์เซอร์อยู่ในเครื่องนี้ เวลาที่ได้จึงขึ้นกับอินเทอร์เน็ตขณะรัน' if self.online else
                 'ทุกอย่างรันในเครื่องเดียว ไม่รวมเวลาส่งข้อมูลผ่านอินเทอร์เน็ต',
                 *(['ชุดความเร็วและหน้าเว็บรันเซิร์ฟเวอร์ในเครื่องนี้ มีแค่ฐานข้อมูลที่อยู่ไกล',
                    'ไม่รันชุดฐานข้อมูลและสิทธิ์ (db-tests) เพราะเขียนลงข้อมูลตั้งต้นของฐานที่ใช้ร่วมกัน']
                   if self.online and not self.meta.get('site') else []),
                 *([] if self.meta.get('allBrowsers') else
                   ['E2E ใช้ Google Chrome เท่านั้น ยังไม่รวม Firefox, WebKit และขนาดมือถือ'])],
                self.owner, self.reviewer),
            'summary': report.verdict_slices(good, suites - good), 'unit': 'ชุด',
            'findings': [f'ผ่าน {good} จาก {suites} ชุด', *found]
                        + [f'{r["title"]} มีรายการที่ไม่ผ่าน: {text(r)}' for r in rows if not r['pass']],
        }, sections, self.out, 'index.html')


def build(out, owner, reviewer):
    book = Book(out, owner, reviewer)
    book.static()
    book.cases('unit-client', 'Unit test หน้าเว็บ', 'รายงาน unit test ของหน้าเว็บ', vitest_cases(out, 'unit-client'), (
        'ตรวจว่าแต่ละส่วนของหน้าเว็บทำงานถูกต้องเมื่อแยกจากส่วนอื่น', 'ทุกเคสต้องผ่าน และ coverage ไม่ต่ำกว่าที่ตั้งไว้',
        'Vitest กับเบราว์เซอร์จำลอง (happy-dom)', 'ไม่ได้ใช้เบราว์เซอร์จริงและไม่ได้เรียก API จริง'),
        book.coverage('unit-client', 'coverage-client'))
    book.cases('unit-server', 'Unit test เซิร์ฟเวอร์', 'รายงาน unit test ของเซิร์ฟเวอร์', vitest_cases(out, 'unit-server'), (
        'ตรวจการคำนวณ กฎ และการตรวจข้อมูลของเซิร์ฟเวอร์', 'ทุกเคสต้องผ่าน และ coverage ไม่ต่ำกว่าที่ตั้งไว้',
        'Vitest โดยจำลองฐานข้อมูล', 'เคสที่ต้องใช้ฐานข้อมูลจริงอยู่ในรายงานอีกฉบับ'),
        book.coverage('unit-server', 'coverage-server'))
    db = book.meta['db']
    book.cases('db-tests', 'ฐานข้อมูลและสิทธิ์รายวิชา', 'รายงานการทดสอบกับฐานข้อมูลจริงและสิทธิ์รายวิชา',
               vitest_cases(out, 'db-tests'), (
                   'ตรวจว่า API บันทึกข้อมูลถูกต้อง และอาจารย์เข้าถึงได้เฉพาะรายวิชาของตน', 'ทุกเคสต้องผ่าน',
                   'Vitest เรียก API กับ Postgres ที่สร้างใหม่และรัน migration ครบ',
                   'ไม่ได้ผ่านหน้าเว็บ และใช้ Postgres ในเครื่อง ไม่ใช่ Supabase'), db=db)
    e2e = playwright_cases(out)
    notes, last = book.compare(e2e) if book.online and e2e else ([], [])
    book.cases('e2e', 'E2E ผ่านเบราว์เซอร์', 'รายงานการทดสอบทั้งระบบผ่านเบราว์เซอร์', e2e, (
        'ตรวจว่าผู้ใช้ทำงานได้ตั้งแต่ต้นจนจบ' + (' เมื่อฐานข้อมูลหรือเว็บอยู่บนอินเทอร์เน็ต' if book.online else
                                              ' รวมการเข้าถึงสำหรับผู้พิการ (accessibility)'), 'ทุกเคสต้องผ่าน',
        'Playwright เปิดหน้าเว็บที่ build สำหรับใช้งานจริง กับเซิร์ฟเวอร์และฐานข้อมูลจริง',
        ['ไม่ได้เข้าสู่ระบบผ่าน Google จริง',
         *([] if book.meta.get('allBrowsers') else ['ยังไม่รวม Firefox, WebKit และขนาดมือถือ'])], 'Google Chrome'),
        [*book.journey(), {'title': 'รายละเอียดเพิ่มเติม',
                           'html': '<p><a href="../e2e-detail/index.html">หน้าของ Playwright (ขั้นตอนของแต่ละเคส)</a></p>'}]
        if e2e else (), db=db, last=last, notes=notes)
    book.mutation()
    book.speed()
    if not book.index:
        sys.exit('ไม่มีผลให้สร้างรายงาน')
    book.contents()
    for r in book.index:
        perf.say(f'  {report.verdict(r["pass"])} {r["title"]}')
    perf.say(f'รายงาน: {out / "index.html"}')
    return all(r['pass'] for r in book.index)


def pick_groups(ap, args, known):
    only, skip = (set(filter(None, (v or '').split(','))) for v in (args.only, args.skip))
    if (only | skip) - set(known):
        ap.error('ไม่รู้จักชุด ' + ', '.join(sorted((only | skip) - set(known))) + ' · มี: ' + ', '.join(known))
    return [g for g in known if (not only or g in only) and g not in skip]


def clean_online():
    """ข้อมูลทดสอบที่ค้างของทุกชุดที่เขียนลงฐานข้อมูลจริง"""
    env = {**os.environ, 'DATABASE_URL': perf.env_database_url()}
    codes = [subprocess.run([perf.tool(tool), *args], cwd=ROOT, env=env).returncode for tool, *args in (
        ('node', RUN_ONLINE, '--clean'), ('npx', 'tsx', FLOW_DB, 'clean', 'all'),
        ('npx', 'tsx', 'test/performance/data/seed-perf.ts', 'down'))]
    return max(codes)


def run_online(ap, args):
    options = [x for name in ('url', 'api') if getattr(args, name) for x in (f'--{name}', getattr(args, name))]
    if args.clean:
        return clean_online()
    if args.read_only:
        return subprocess.run([perf.tool('node'), RUN_ONLINE, *options, '--read-only'], cwd=ROOT).returncode
    # ชุดความเร็วเปิดเซิร์ฟเวอร์ของตัวเอง จึงวัดเว็บที่ deploy แล้วไม่ได้
    groups = pick_groups(ap, args, [g for g in ONLINE_GROUPS if not (args.url and g == 'perf')])
    started = datetime.now()
    host = re.search(r'@([^:/?]+)', perf.env_database_url())[1]
    out = ROOT / 'reports' / f'online-{started:%Y-%m-%d_%H%M%S}'
    runner = Runner(out)
    meta = {**perf.run_facts(started, 'env'), 'online': True, 'site': args.url,
            'db': f'Supabase ({host})' if 'supabase' in host else f'DATABASE_URL ({host})'}
    (out / 'data/meta.json').write_text(json.dumps(meta, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    compare_local.copy_local(ROOT / 'reports', out, [k for g in groups for k in ONLINE_GROUPS[g]])
    runner.online(groups, options)
    return 0 if build(out, args.owner, args.reviewer) else 1


def main():
    ap = argparse.ArgumentParser(description='รันการทดสอบทุกชุดแล้วสร้างรายงาน')
    ap.add_argument('--only', metavar='ชุด', help='เฉพาะชุดเหล่านี้ คั่นด้วยจุลภาค: ' + ', '.join(GROUPS))
    ap.add_argument('--skip', metavar='ชุด', default='', help='ข้ามชุดเหล่านี้')
    ap.add_argument('--online', action='store_true', help='กับ Supabase หรือเว็บที่ deploy แล้ว เทียบกับ local (ชุด: db, e2e, perf)')
    ap.add_argument('--url', help='กับ --online: เว็บที่ deploy แล้ว')
    ap.add_argument('--api', help='กับ --url: origin ของ API เมื่ออยู่คนละโดเมนกับหน้าเว็บ')
    ap.add_argument('--read-only', action='store_true', help='กับ --url: ตรวจโดยไม่เขียนข้อมูล ไม่มีรายงาน')
    ap.add_argument('--clean', action='store_true', help='กับ --online: ลบข้อมูลทดสอบที่ค้าง แล้วจบ')
    ap.add_argument('--from', dest='source', type=Path, metavar='โฟลเดอร์',
                    help='สร้างรายงานใหม่จากผลเดิม ไม่ต้องรัน')
    report.add_name_args(ap)
    args = ap.parse_args()
    if args.source:
        return 0 if build(args.source.resolve(), args.owner, args.reviewer) else 1
    if args.online:
        return run_online(ap, args)
    if args.url or args.api or args.read_only or args.clean:
        ap.error('--url --api --read-only --clean ใช้กับ --online')
    groups = pick_groups(ap, args, GROUPS)

    started = datetime.now()
    out = ROOT / 'reports' / f'all-{started:%Y-%m-%d_%H%M%S}'
    runner = Runner(out)
    meta = {**perf.run_facts(started, 'docker'), 'allBrowsers': bool(os.environ.get('E2E_ALL_BROWSERS'))}
    (out / 'data/meta.json').write_text(json.dumps(meta, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    for group in groups:
        getattr(runner, group)()
    return 0 if build(out, args.owner, args.reviewer) else 1


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    sys.stderr.reconfigure(encoding='utf-8')
    sys.exit(main())

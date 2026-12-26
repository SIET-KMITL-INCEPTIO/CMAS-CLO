# -*- coding: utf-8 -*-
"""เคสทดสอบความเร็วของคุณ: แก้หรือเพิ่มเคสในไฟล์นี้ แล้วรัน

    npm run perf:my                          # ทุกเคส
    npm run perf:my -- --only คะแนน          # เฉพาะเคสที่ชื่อมีคำนี้
    npm run perf:my -- --rounds 5            # รอบน้อย ไว้ลองว่าเคสเขียนถูก

ข้อมูลมาตรฐานที่มีให้ทุกครั้ง: รายวิชา 50, 200 และ 500 คน แต่ละวิชามี 5 CLO,
20 กิจกรรม (เต็ม 10) และคะแนนครบทุกช่อง · ทุกเคสถูกวัดกับทั้งสามขนาด

ในเคสใช้ได้
    api.course        รหัสรายวิชา            api.size    จำนวนนักศึกษา
    api.students      [{id, studentCode, name, scores}]
    api.activities    [{id, name, maxScore}]
    api.clos          [{id, number, description}]
    api.round         เลขรอบ ไม่ซ้ำกัน ใช้ทำค่าที่ห้ามซ้ำ
    api.get / post / put / patch / delete    ยิง API จับเวลา แล้วคืน data
    with api.untimed():                      ยิงโดยไม่นับเวลา (เตรียม / เก็บกวาด)
"""
from perf_kit import main, test


# ── อ่านข้อมูล: เกณฑ์จาก SRS (NFR-01 หน้าตาราง 2 วินาที · NFR-02 คำนวณผล 1 วินาที) ──

@test('เปิดตารางคะแนน', limit_ms=2000)
def open_scores(api):
    # หน้าละไม่เกิน 200 คน: วิชา 500 คนจึงได้หน้าแรกเหมือนที่ผู้ใช้เห็น
    api.get(f'/courses/{api.course}/scores?perPage=200&page=1')


@test('ค้นหานักศึกษา', limit_ms=2000)
def search_student(api):
    code = api.students[-1]['studentCode']
    api.get(f'/courses/{api.course}/students?q={code}&perPage=100')


@test('สรุปรายวิชา', limit_ms=1000)
def course_summary(api):
    api.get(f'/courses/{api.course}/dashboard/summary')


# ── หลายคำขอในเคสเดียว: เวลารวมกัน ──

@test('เปิดวิชาแล้วดูผลรายคน', limit_ms=2000)
def open_one_student(api):
    api.get(f'/courses/{api.course}')
    api.get(f'/courses/{api.course}/dashboard/students/{api.students[0]["id"]}')


# ── เขียนข้อมูล: SRS ไม่ได้กำหนดเวลาไว้ 1 วินาทีเป็นค่าตั้งต้น ปรับได้ ──

@test('แก้คะแนน 1 ช่อง', limit_ms=1000)
def edit_one_score(api):
    student, activity = api.students[0]['id'], api.activities[0]['id']
    with api.untimed():  # ต้องส่งค่าเดิมไปด้วย (from) ไม่ตรงกับในระบบจะได้ 409
        grid = api.get(f'/courses/{api.course}/scores?perPage=200&page=1')
    old = grid['students'][0]['scores'][activity]
    api.put(f'/courses/{api.course}/scores', {'scores': [
        {'studentId': student, 'activityId': activity, 'from': old, 'score': (old + 1) % 11}]})


@test('เพิ่มนักศึกษา 1 คน', limit_ms=1000)
def add_student(api):
    created = api.post(f'/courses/{api.course}/students', {
        'studentCode': str(98_000_000 + api.round), 'name': 'นักศึกษาใหม่'})
    with api.untimed():  # ลบออก รายวิชาจึงมีขนาดเท่าเดิมทุกรอบ
        api.delete(f'/students/{created["id"]}?confirm=true')


# ── ส่งข้อมูลออกเป็น Excel: SRS ไม่ได้กำหนดเวลาไว้ 5 วินาทีเป็นค่าตั้งต้น ปรับได้ ──

@test('ส่งออก Excel: คะแนน', limit_ms=5000)
def export_scores(api):
    api.get(f'/courses/{api.course}/scores/export')


@test('ส่งออก Excel: ผลลัพธ์ CLO', limit_ms=5000)
def export_results(api):
    api.get(f'/courses/{api.course}/dashboard/export')


@test('ส่งออก Excel: เกรด', limit_ms=5000)
def export_grades(api):
    api.get(f'/courses/{api.course}/grades/export')


@test('ส่งออก Excel: รายชื่อ', limit_ms=5000)
def export_roster(api):
    api.get(f'/courses/{api.course}/students/export')


# ── เคสของคุณ: คัดลอกบล็อกนี้ เอา # ออก แล้วเปลี่ยนชื่อ เกณฑ์ และ path ──
# path ทั้งหมดดูได้จาก app/server/src/modules/*/*.route.ts (ไม่ต้องใส่ /api/v1)

# @test('รายการ CLO', limit_ms=2000)
# def list_clos(api):
#     api.get(f'/courses/{api.course}/clos')


if __name__ == '__main__':
    main()

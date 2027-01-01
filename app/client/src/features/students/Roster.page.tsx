/**
 * นักศึกษาและคะแนน — viewRoster of index-q.html: the roster and the scores are
 * one table (T5). Adding, editing, withdrawing (R2: out of every denominator,
 * scores kept, reversible) and deleting a student happen here; so does
 * everything that touches a score. The total (%) column waits for the
 * class-wide results endpoint (G3, issue #33): a total is an attainment
 * number and has one calculation, on the server (FR-88).
 */
import { useRef, useState } from "react"
import { Link } from "react-router-dom"
import { toast } from "sonner"
import { Modal } from "../../components/overlay/Sheet.tsx"
import { useCan } from "../../hooks/useCan.ts"
import { ConfirmDelete } from "../clos/ConfirmDelete.tsx"
import type { Course } from "../courses/course.types.ts"
import { CoursePage } from "../courses/CoursePage.tsx"
import { useCourseContext } from "../courses/useCourseContext.ts"
import { excelApi } from "../excel/excel.api.ts"
import { useAddinRelease } from "../excel/useExcel.ts"
import type { GridStudent } from "../scores/score.types.ts"
import { ChangesDrawer } from "../scores/ChangesDrawer.tsx"
import { ImportExcel } from "../scores/ImportExcel.tsx"
import { scoresApi } from "../scores/scores.api.ts"
import { ScoreGrid } from "../scores/ScoreGrid.tsx"
import { useClassResults } from "../dashboard/useDashboard.ts"
import { useScoreGrid } from "../scores/useScores.ts"
import { StudentForm } from "./StudentForm.tsx"
import { studentsApi } from "./students.api.ts"
import { useDeleteStudent, useRestoreStudent, useWithdrawStudent } from "./useStudents.ts"
import { failureOf } from "../../components/page/failureOf.ts"
import { Loading } from "../../components/page/Loading.tsx"
import { PageState } from "../../components/page/PageState.tsx"

const TITLE = "นักศึกษาและคะแนน"

/** One kind of data, the same two actions: นำเข้า and ส่งออก. A group the caller may do neither in is not drawn. */
function ExcelGroup({
  label,
  canImport,
  canExport,
  onImport,
  onExport,
}: {
  label: string
  canImport: boolean
  canExport: boolean
  onImport: () => void
  onExport: () => void
}) {
  if (!canImport && !canExport) return null
  return (
    <div role="group" aria-label={label}>
      <div className="mb-1.5 text-[13px] text-dim" aria-hidden="true">
        {label}
      </div>
      <div className="grid grid-cols-2 gap-2">
        {canImport && (
          <button type="button" className="btn btn-primary" onClick={onImport}>
            นำเข้า
          </button>
        )}
        {canExport && (
          <button type="button" className="btn" onClick={onExport}>
            ส่งออก
          </button>
        )}
      </div>
    </div>
  )
}

/** A fresh page per course: the page number, an open dialog and the undo list belong to the course they began in. */
export default function Roster() {
  const { course } = useCourseContext()
  return <CourseRoster key={course.id} course={course} />
}

function CourseRoster({ course }: { course: Course }) {
  const can = useCan(course)
  const [page, setPage] = useState(1)
  const grid = useScoreGrid(course.id, page)
  // "รวม (%)" (#33): the server's totals, one request for the whole class.
  const results = useClassResults(course.id)
  const totals = new Map((results.data ?? []).map((r) => [r.studentId, r]))
  const [form, setForm] = useState<GridStudent | "new" | null>(null)
  const [deleting, setDeleting] = useState<GridStudent | null>(null)
  const [excel, setExcel] = useState(false)
  const [importing, setImporting] = useState<"roster" | "scores" | null>(null)
  const [history, setHistory] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const release = useAddinRelease()
  const withdraw = useWithdrawStudent()
  const restore = useRestoreStudent()
  const remove = useDeleteStudent()

  const data = grid.data
  const failed = (err: Error) => toast.error(err.message)
  /**
   * ถอน / คืนสถานะ, one at a time per student: the server refuses the second of a double click.
   * mutateAsync, because mutate's callbacks tell only the last of several students.
   */
  const moving = useRef(new Set<string>())
  const move = (s: GridStudent, by: typeof withdraw, done: string) => {
    if (moving.current.has(s.id)) return
    moving.current.add(s.id)
    by.mutateAsync(s.id)
      .then(() => toast.success(done), failed)
      .finally(() => moving.current.delete(s.id))
  }
  const canManage = can("student.write")
  const total = data?.meta.total ?? 0
  const pages = Math.max(1, Math.ceil(total / (data?.meta.perPage ?? 200)))
  // The last page is gone (its only student was deleted): show the one before it.
  if (data && page > pages) setPage(pages)

  const addButton = (
    <>
      {canManage && (
        <button type="button" className="btn btn-primary" onClick={() => setForm("new")}>
          เพิ่มนักศึกษา
        </button>
      )}
      {(can("score.import") || can("score.export") || canManage) && (
        <button type="button" className="btn" onClick={() => setExcel(true)}>
          Excel
        </button>
      )}
      <button type="button" className="btn" onClick={() => setHistory(true)}>
        ประวัติการแก้
      </button>
    </>
  )
  const help = (
    <>
      หนึ่งแถวคือหนึ่งการลงทะเบียน · ช่องว่าง = ยังไม่ประเมิน ไม่ใช่ 0 ·
      ถอนรายวิชาแล้วคะแนนเดิมยังอยู่และคืนสถานะได้
    </>
  )

  const failure = failureOf(grid)
  let body
  if (grid.isLoading) body = <Loading />
  else if (failure)
    body = (
      <PageState {...failure} what="รายชื่อนักศึกษา">
        {null}
      </PageState>
    )
  else if (!data) body = null
  else if (data.students.length === 0)
    body = (
      <div className="card px-6 py-10 text-center">
        <div className="text-[16px] text-ink">ยังไม่มีรายชื่อนักศึกษา</div>
        <div className="mt-1.5 text-[14px] text-dim">เพิ่มทีละคนในตาราง</div>
        {canManage && (
          <button type="button" className="btn btn-primary mt-4" onClick={() => setForm("new")}>
            เพิ่มนักศึกษา
          </button>
        )}
      </div>
    )
  else if (data.activities.length === 0)
    body = (
      <div className="card px-6 py-10 text-center">
        <div className="text-[16px] text-ink">
          {data.students.length} คน · ยังไม่มีกิจกรรมให้กรอกคะแนน
        </div>
        <div className="mt-1.5 text-[14px] text-dim">
          สร้างกิจกรรมก่อน แล้วกลับมากรอกคะแนนที่นี่
        </div>
      </div>
    )
  else
    body = (
      <>
        <ScoreGrid
          courseId={course.id}
          grid={data}
          canEdit={can("score.edit")}
          canManage={canManage}
          totals={totals}
          passCriteria={course.passCriteria}
          actions={{
            edit: setForm,
            withdraw: (s) =>
              move(s, withdraw, `${s.studentCode} ถอนรายวิชาแล้ว — คะแนนเดิมยังอยู่`),
            restore: (s) => move(s, restore, `${s.studentCode} กลับเข้ารายวิชาแล้ว`),
            remove: setDeleting,
          }}
        />
        {pages > 1 && (
          <div className="no-print mt-3 flex items-center gap-2 text-[14px]">
            <button
              type="button"
              className="btn"
              disabled={page === 1}
              onClick={() => setPage(page - 1)}
            >
              ‹ ก่อนหน้า
            </button>
            <span className="tnum">
              หน้า {page} / {pages} · {total} คน
            </span>
            <button
              type="button"
              className="btn"
              disabled={page >= pages}
              onClick={() => setPage(page + 1)}
            >
              ถัดไป ›
            </button>
          </div>
        )}
      </>
    )

  return (
    <CoursePage title={TITLE} tools={addButton} help={help}>
      {body}
      {excel && (
        <Modal
          open
          onClose={() => setExcel(false)}
          title="นำเข้า / ส่งออก Excel"
          sub="ตรวจไฟล์ก่อนบันทึกเสมอ — ยังไม่เขียนอะไรจนกว่าจะยืนยัน"
        >
          {/* Two things, each with the same two actions. The template is the
              first step of the import window, so it has no button here. */}
          <div className="grid gap-4">
            <ExcelGroup
              label="รายชื่อนักศึกษา"
              canImport={canManage}
              canExport={can("score.export")}
              onImport={() => {
                setExcel(false)
                setImporting("roster")
              }}
              onExport={() => studentsApi.exportRoster(course.id).catch(failed)}
            />
            <ExcelGroup
              label="คะแนน"
              canImport={can("score.import")}
              canExport={can("score.export")}
              onImport={() => {
                setExcel(false)
                setImporting("scores")
              }}
              onExport={() => scoresApi.exportScores(course.id).catch(failed)}
            />
            {/* FR-73..76: one .xlsm per course with the sync VBA inside. It is handed
                out only here, behind a sign-in, and connects itself when opened. */}
            {can("score.edit") && (
              <div role="group" aria-label="กรอกคะแนนใน Excel แบบซิงก์ทันที">
                <div className="mb-1.5 text-[13px] text-dim" aria-hidden="true">
                  กรอกคะแนนใน Excel แบบซิงก์ทันที
                </div>
                <button
                  type="button"
                  className="btn btn-primary w-full"
                  disabled={!release.data?.workbook.available || downloading}
                  onClick={() => {
                    setDownloading(true)
                    excelApi
                      .downloadWorkbook(course.id)
                      .catch(failed)
                      .finally(() => setDownloading(false))
                  }}
                >
                  {downloading ? "กำลังดาวน์โหลด…" : "ดาวน์โหลดไฟล์กรอกคะแนน (.xlsm)"}
                </button>
                <p className="mt-1.5 text-[12px] text-dim">
                  {release.data && !release.data.workbook.available
                    ? "ยังไม่เปิดให้ดาวน์โหลด — รอผู้ดูแลเผยแพร่ไฟล์"
                    : "เปิดภายใน 10 นาทีแล้วเชื่อมต่อเอง · ครั้งแรกบน Windows: คลิกขวาที่ไฟล์ → Properties → Unblock"}
                  {" · "}
                  <Link
                    to={`/excel/link?course=${course.id}`}
                    className="underline"
                    onClick={() => setExcel(false)}
                  >
                    ใช้ add-in แทน
                  </Link>
                </p>
              </div>
            )}
          </div>
        </Modal>
      )}
      {importing && (
        <ImportExcel kind={importing} courseId={course.id} onClose={() => setImporting(null)} />
      )}
      {history && <ChangesDrawer courseId={course.id} onClose={() => setHistory(false)} />}
      {form && (
        <StudentForm
          courseId={course.id}
          student={form === "new" ? null : form}
          onClose={() => setForm(null)}
        />
      )}
      {deleting && (
        <ConfirmDelete
          title={`ลบนักศึกษา — ${deleting.studentCode} ${deleting.name}`}
          label="ลบนักศึกษา"
          rows={[["แถวคะแนน", Object.values(deleting.scores).filter((v) => v !== null).length]]}
          note="การลงทะเบียนในรายวิชาอื่นของรหัสเดียวกันจะไม่ถูกแตะต้อง · ถ้าแค่ไม่เรียนแล้วให้ใช้ “ถอน” แทน — คะแนนเดิมจะยังอยู่"
          pending={remove.isPending}
          onClose={() => setDeleting(null)}
          onConfirm={() =>
            remove.mutate(deleting.id, {
              onSuccess: () => {
                toast.success(`ลบ ${deleting.studentCode} แล้ว`)
                setDeleting(null)
              },
              onError: failed,
            })
          }
        />
      )}
    </CoursePage>
  )
}

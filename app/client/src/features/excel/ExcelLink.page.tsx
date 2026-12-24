/**
 * เชื่อมต่อ Excel (FR-73, FR-74): the instructor types the code the CMAS
 * add-in for Excel shows and picks ONE course. The add-in then reads that
 * course and writes its scores for 8 hours, and nothing else. Live
 * connections are listed below, each can be cut at once.
 *
 * The add-in lands people here from its own dialog (verifyUrl /excel/link),
 * so the page is the code box first, the live connections beside it, and the
 * install steps below for whoever has no CMAS tab yet.
 */
import { useMemo, useState } from "react"
import { useSearchParams } from "react-router-dom"
import { toast } from "sonner"
import { PageHeader } from "../../components/page/PageHeader.tsx"
import { PageState } from "../../components/page/PageState.tsx"
import { Field } from "../../components/ui/Badges.tsx"
import { useAuthStore } from "../auth/useAuthStore.ts"
import { byTerm, useCourseList } from "../courses/useCourses.ts"
import { AddinInstall } from "./AddinInstall.tsx"
import { ExcelConnections } from "./ExcelConnections.tsx"
import { formatUserCode, useApproveExcel } from "./useExcel.ts"

export default function ExcelLink() {
  const me = useAuthStore((s) => s.me)
  const courses = useCourseList()
  const approve = useApproveExcel()

  // ?code= and ?course= come from a score workbook, which opens this page on its
  // own code; ?course= alone from the Excel dialog on a course's roster page.
  const [params] = useSearchParams()
  const [code, setCode] = useState(() => formatUserCode(params.get("code") ?? ""))
  const [courseId, setCourseId] = useState(params.get("course") ?? "")
  const [error, setError] = useState<string | null>(null)

  // Only courses the caller teaches: the server checks score.edit anyway (ADMIN does no teaching, D-1).
  const teaching = useMemo(
    () =>
      [...(courses.data?.courses ?? [])]
        .filter((c) => c.instructors.some((i) => i.userId === me?.id))
        .sort(byTerm),
    [courses.data, me?.id],
  )
  // A ?course= the caller doesn't teach falls back to the first one they do.
  const chosen = teaching.some((c) => c.id === courseId) ? courseId : teaching[0]?.id || ""

  const submit = () => {
    const userCode = code.replace("-", "")
    if (userCode.length !== 8) return setError("กรอกรหัส 8 ตัวตามที่ Excel แสดง")
    if (!chosen) return setError("เลือกรายวิชา")
    approve.mutate(
      { userCode, courseId: chosen },
      {
        onSuccess: () => {
          toast.success("เชื่อมต่อแล้ว — กลับไปที่ Excel ได้เลย")
          setCode("")
          setError(null)
        },
        onError: (e) => setError(e.message),
      },
    )
  }

  return (
    <>
      <PageHeader
        title="เชื่อมต่อ Excel"
        sub="กรอกรหัสจาก add-in CMAS ใน Excel"
        help={
          <>
            Excel จะแก้คะแนนของรายวิชาที่เลือกได้ 1 วิชา นาน 8 ชั่วโมง · ไม่มีรหัสผ่านอยู่ในไฟล์ ·
            ตัดการเชื่อมต่อได้ทุกเมื่อในหน้านี้ · CMAS ไม่ส่ง add-in ทางอีเมล ไฟล์ .xlsm หรือ .xlam
            ที่แนบมาในอีเมลไม่ใช่ของ CMAS
          </>
        }
      />
      {/* space-y on .cbody, not grid: it has a fixed height, and a grid would shrink the cards */}
      <div className="cbody space-y-4">
        <div className="grid gap-4 lg:grid-cols-2">
          <PageState
            loading={courses.isLoading}
            error={courses.error}
            onRetry={() => void courses.refetch()}
            what="รายวิชา"
          >
            <section className="card p-5" aria-labelledby="xl-connect">
              <h2 id="xl-connect" className="mb-3 text-[17px] font-semibold">
                กรอกรหัสที่ Excel แสดง
              </h2>
              {teaching.length === 0 ? (
                <p className="text-[14px] text-dim">คุณยังไม่ได้เป็นผู้สอนของรายวิชาใด</p>
              ) : (
                <form
                  className="grid gap-4"
                  noValidate
                  onSubmit={(e) => {
                    e.preventDefault()
                    submit()
                  }}
                >
                  <Field label="รหัสจาก Excel" htmlFor="xl-code" required error={error}>
                    <input
                      id="xl-code"
                      className="inp font-mono text-[20px] tracking-[0.2em] uppercase"
                      autoComplete="off"
                      autoFocus
                      inputMode="text"
                      placeholder="ABCD-2345"
                      value={code}
                      onChange={(e) => {
                        setCode(formatUserCode(e.target.value))
                        setError(null)
                      }}
                      aria-invalid={error ? true : undefined}
                    />
                  </Field>
                  <Field label="รายวิชา" htmlFor="xl-course" required>
                    <select
                      id="xl-course"
                      className="inp"
                      value={chosen}
                      onChange={(e) => setCourseId(e.target.value)}
                    >
                      {teaching.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.code} {c.name} · Sec {c.section} · {c.semester}/{c.year}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <div>
                    <button type="submit" className="btn btn-primary" disabled={approve.isPending}>
                      {approve.isPending ? "กำลังเชื่อมต่อ…" : "เชื่อมต่อ"}
                    </button>
                  </div>
                </form>
              )}
            </section>
          </PageState>
          <ExcelConnections />
        </div>

        <AddinInstall courseId={chosen} />
      </div>
    </>
  )
}

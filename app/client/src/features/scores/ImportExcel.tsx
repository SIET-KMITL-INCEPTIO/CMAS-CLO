/**
 * modalImport of index-q.html: three steps for both the roster and the scores —
 * choose the file, check it, confirm. Nothing is written until the last step
 * (FR-69); an empty cell in the file never overwrites a score (FR-62); the rows
 * that failed come back as a file to correct (FR-65).
 */
import { useRef, useState } from "react"
import { toast } from "sonner"
import { Modal } from "../../components/overlay/Sheet.tsx"
import { Chip } from "../../components/ui/Badges.tsx"
import { ApiError } from "../../lib/apiClient.ts"
import { ScrollX } from "../../components/page/ScrollX.tsx"
import { studentsApi } from "../students/students.api.ts"
import { useCommitRosterImport } from "../students/useStudents.ts"
import { scoresApi } from "./scores.api.ts"
import { useImportPreview, type ImportKind as Kind } from "./useImportPreview.ts"
import { useCommitScoreImport } from "./useScores.ts"
import { errorText } from "../../lib/errorText.ts"

const COPY: Record<Kind, { title: string; template: string; okWord: string }> = {
  roster: {
    title: "นำเข้ารายชื่อจาก Excel",
    template: "ดาวน์โหลดเทมเพลตรายชื่อ",
    okWord: "เพิ่มได้",
  },
  scores: { title: "นำเข้าคะแนนจาก Excel", template: "ดาวน์โหลดเทมเพลตคะแนน", okWord: "บันทึกได้" },
}

export function ImportExcel({
  kind,
  courseId,
  onClose,
}: {
  kind: Kind
  courseId: string
  onClose: () => void
}) {
  const copy = COPY[kind]
  const unit = kind === "roster" ? "คน" : "แถว"
  const input = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File | null>(null)
  const [done, setDone] = useState<{ ok: number; failed: number; uploadLogId?: string } | null>(
    null,
  )
  const commitRoster = useCommitRosterImport(courseId)
  const commitScores = useCommitScoreImport(courseId)

  const check = useImportPreview(kind, courseId)
  const preview = check.data
  const committing = commitRoster.isPending || commitScores.isPending
  // isPending arrives a render late: a double click gets past it, and the preview works only once.
  const sending = useRef(false)

  const commit = () => {
    if (!preview || sending.current) return
    sending.current = true
    const result = (r: unknown) => {
      const x = (r ?? {}) as {
        recordsOk?: number
        recordsFail?: number
        uploadLogId?: string
        written?: number
      }
      return {
        ok: x.recordsOk ?? x.written ?? preview.summary.ok,
        failed: x.recordsFail ?? preview.summary.failed,
        uploadLogId: x.uploadLogId,
      }
    }
    let shown = false
    // These two run only while the dialog is up; the answer is told even after it was dismissed.
    const opts = {
      onSuccess: (r: unknown) => {
        shown = true
        setDone(result(r))
      },
      onError: (err: Error) => {
        sending.current = false
        // The course moved after the check and the preview is used up: check the file again.
        if (err instanceof ApiError && err.status === 409 && file) check.mutate(file)
      },
    }
    const write = kind === "roster" ? commitRoster : commitScores
    write.mutateAsync(preview.previewToken, opts).then(
      (r) => {
        if (shown) return
        const { ok, failed } = result(r)
        toast.success(`${copy.okWord} ${ok} ${unit}${failed > 0 ? ` · ไม่ผ่าน ${failed} แถว` : ""}`)
      },
      (err: Error) => toast.error(err.message),
    )
  }

  const template = () =>
    (kind === "roster" ? studentsApi.template(courseId) : scoresApi.template(courseId)).catch(
      (e: Error) => toast.error(e.message),
    )

  return (
    <Modal
      open
      onClose={onClose}
      title={copy.title}
      sub={
        done
          ? "นำเข้าเสร็จแล้ว"
          : preview
            ? `ขั้นที่ 2 จาก 3 · ตรวจไฟล์ ${file?.name ?? ""}`
            : "ขั้นที่ 1 จาก 3 · เลือกไฟล์"
      }
      footer={
        done ? (
          <button type="button" className="btn btn-primary" onClick={onClose}>
            ปิด
          </button>
        ) : (
          <>
            <button type="button" className="btn" onClick={onClose}>
              ยกเลิก
            </button>
            {preview && (
              <button
                type="button"
                className="btn btn-primary"
                disabled={committing || preview.summary.ok === 0}
                onClick={commit}
              >
                ยืนยันนำเข้า {preview.summary.ok} {unit}
              </button>
            )}
          </>
        )
      }
    >
      {done ? (
        <div className="space-y-3 text-[14px]">
          <div className="rounded-lg bg-okBg px-4 py-3 text-ok">
            {copy.okWord} {done.ok} {unit}
            {done.failed > 0 && <span className="text-bad"> · ไม่ผ่าน {done.failed} แถว</span>}
          </div>
          {done.failed > 0 && done.uploadLogId && (
            <button
              type="button"
              className="btn"
              onClick={() =>
                scoresApi
                  .uploadErrors(done.uploadLogId!)
                  .catch((e: Error) => toast.error(e.message))
              }
            >
              ดาวน์โหลดรายงานแถวที่ไม่ผ่าน
            </button>
          )}
        </div>
      ) : !preview ? (
        <div className="space-y-4">
          <button type="button" className="btn" onClick={template}>
            {copy.template}
          </button>
          <div>
            <input
              ref={input}
              type="file"
              accept=".xlsx"
              className="file-btn block text-[14px] text-dim"
              aria-label="เลือกไฟล์ Excel"
              onChange={(e) => {
                setFile(e.target.files?.[0] ?? null)
                // Drop a check still running: its answer is about the file before this one.
                check.reset()
              }}
            />
            <div className="mt-1 text-[13px] text-dim">
              ไฟล์ .xlsx ขนาดไม่เกิน 10 MB · ยังไม่บันทึกอะไรจนกว่าจะยืนยัน
            </div>
          </div>
          {check.error && <div className="ferr">{errorText(check.error)}</div>}
          <button
            type="button"
            className="btn btn-primary"
            disabled={!file || check.isPending}
            onClick={() => file && check.mutate(file)}
          >
            ตรวจไฟล์
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2 text-[14px]">
            <Chip tone="info">ทั้งหมด {preview.summary.total} แถว</Chip>
            <Chip tone="ok">
              {copy.okWord} {preview.summary.ok}
            </Chip>
            {preview.summary.failed > 0 && <Chip tone="bad">ไม่ผ่าน {preview.summary.failed}</Chip>}
          </div>
          {preview.notes.map((n) => (
            <div key={n} className="text-[13px] text-warn">
              {n}
            </div>
          ))}
          <ScrollX label="ผลตรวจไฟล์รายแถว" className="max-h-[40vh] overflow-y-auto">
            <table className="dt">
              <thead>
                <tr>
                  <th style={{ width: 56 }}>แถว</th>
                  <th>รหัส</th>
                  <th>ผล</th>
                </tr>
              </thead>
              <tbody>
                {preview.rows.map((r) => (
                  <tr key={r.row}>
                    <td className="tnum text-dim">{r.row}</td>
                    <td className="tnum">
                      {r.studentCode || "—"}
                      {r.extra && <span className="ml-2 text-[13px] text-dim">{r.extra}</span>}
                    </td>
                    <td className="text-[13px]">
                      {r.status === "ERROR" ? (
                        <span className="text-bad">{r.message}</span>
                      ) : r.status === "SKIP" ? (
                        <span className="text-dim">{r.message}</span>
                      ) : (
                        <span className="text-ok">ผ่าน</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollX>
        </div>
      )}
    </Modal>
  )
}

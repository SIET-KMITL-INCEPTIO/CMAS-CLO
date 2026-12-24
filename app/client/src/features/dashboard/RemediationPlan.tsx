/**
 * แผนพัฒนาผู้เรียน (FR-117) — the prototype's `data-plan` box: free text per
 * student and CLO, saved when the box is left. It never enters a formula.
 */
import { useEffect, useRef, useState } from "react"
import { formatDateTime } from "../../lib/dateTime.ts"
import type { StudentResult } from "./dashboard.types.ts"
import { useSavePlan } from "./useDashboard.ts"

type Plan = StudentResult["remediationPlans"][number]

/** The server's limit (students.validator.ts). */
const MAX = 1000

export function RemediationPlan({
  courseId,
  studentId,
  cloId,
  cloNumber,
  plan,
  canEdit,
}: {
  courseId: string
  studentId: string
  cloId: string
  cloNumber: number
  plan: Plan | undefined
  canEdit: boolean
}) {
  const save = useSavePlan(courseId, studentId)
  const stored = plan?.plan ?? ""
  // null = nothing typed: the box follows the server, so a reload never overwrites a draft.
  const [draft, setDraft] = useState<string | null>(null)

  // What is on its way to the server: leaving the box and then closing the drawer is one save.
  const sent = useRef<string | null>(null)

  const commit = () => {
    if (draft === null) return
    const text = draft.trim()
    if (text === sent.current) return
    if (text === stored && sent.current === null) return setDraft(null)
    sent.current = text
    save.mutate(
      { cloId, plan: text },
      {
        // The draft stays when the save fails, and when more was typed meanwhile.
        onSuccess: () => setDraft((now) => (now === draft ? null : now)),
        onSettled: () => {
          sent.current = null
        },
      },
    )
  }

  // Esc closes the drawer without a blur; what was typed is saved then too.
  const latest = useRef(commit)
  useEffect(() => {
    latest.current = commit
  })
  useEffect(() => () => latest.current(), [])

  if (!canEdit)
    return plan ? (
      <div className="mt-1.5 text-[13px] whitespace-pre-line text-ink2">
        แผนพัฒนาผู้เรียน: {plan.plan}
      </div>
    ) : null

  const id = `plan-${cloId}`
  return (
    <div className="mt-3">
      <label className="mb-1.5 block text-[14px] text-ink" htmlFor={id}>
        แผนพัฒนาผู้เรียน · CLO {cloNumber}
      </label>
      <textarea
        id={id}
        className="inp"
        rows={3}
        maxLength={MAX}
        placeholder="แนวทางช่วยเหลือ เช่น สอบซ่อม งานเพิ่ม ฝึกปฏิบัติเพิ่ม"
        value={draft ?? stored}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        aria-describedby={`${id}-hint`}
      />
      <div id={`${id}-hint`} className="mt-1 text-[12.5px] text-dim">
        {save.isPending ? "กำลังบันทึก…" : "บันทึกเมื่อออกจากช่อง"}
        {plan && ` · แก้ล่าสุด ${formatDateTime(plan.updatedAt)}`}
      </div>
    </div>
  )
}

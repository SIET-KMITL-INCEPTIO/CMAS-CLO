/** The caller's live Excel connections; each can be cut at once (FR-74). */
import { toast } from "sonner"
import { Loading } from "../../components/page/Loading.tsx"
import { useExcelLinks, useRevokeExcel } from "./useExcel.ts"
import { errorText } from "../../lib/errorText.ts"

const when = (iso: string) =>
  new Date(iso).toLocaleString("th-TH", { dateStyle: "medium", timeStyle: "short" })

export function ExcelConnections() {
  const links = useExcelLinks()
  const revoke = useRevokeExcel()
  const cut = (id: string) =>
    revoke.mutate(id, {
      onSuccess: () => toast.success("ตัดการเชื่อมต่อแล้ว"),
      onError: (e) => toast.error(e.message),
    })

  return (
    <section className="card p-5" aria-labelledby="xl-links">
      <h2 id="xl-links" className="mb-3 text-[17px] font-semibold">
        เชื่อมต่ออยู่ตอนนี้
      </h2>
      {links.isLoading ? (
        <Loading className="py-2" />
      ) : links.error ? (
        <p className="text-[14px] text-bad">{errorText(links.error)}</p>
      ) : !links.data?.length ? (
        <p className="text-[14px] text-dim">ไม่มี Excel ที่เชื่อมต่ออยู่</p>
      ) : (
        <ul className="divide-y divide-edge2">
          {links.data.map((l) => (
            <li key={l.id} className="flex flex-wrap items-center gap-3 py-3 first:pt-0 last:pb-0">
              <div className="min-w-[200px] flex-1">
                <div className="text-[14px]">
                  {l.course.code} {l.course.name} · Sec {l.course.section}
                </div>
                <div className="text-[13px] text-dim">
                  {l.lastUsedAt ? `ใช้ล่าสุด ${when(l.lastUsedAt)}` : "ยังไม่ได้ใช้"} · หมดอายุ{" "}
                  {when(l.expiresAt)}
                </div>
              </div>
              <button
                type="button"
                className="btn no-print"
                disabled={revoke.isPending}
                onClick={() => cut(l.id)}
              >
                ตัดการเชื่อมต่อ
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

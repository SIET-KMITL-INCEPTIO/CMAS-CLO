/**
 * How to install the CMAS add-in, written for someone who has never installed
 * one: four numbered steps, each with a small drawing of what Excel or Windows
 * shows and the one thing to click marked in it. The drawings are decoration
 * (aria-hidden); the text beside them says everything.
 *
 * Not code-signed, so the SHA-256 stays on the page (FR-75), folded away.
 */
import { useState, type ReactNode } from "react"
import { Link } from "react-router-dom"
import { toast } from "sonner"
import { excelApi } from "./excel.api.ts"
import { useAddinRelease } from "./useExcel.ts"

/** The control to click, outlined in a drawing. */
const Target = ({ children }: { children: ReactNode }) => (
  <span className="rounded-xs bg-okBg px-2 py-1 text-ok ring-2 ring-okBar">{children}</span>
)

/** A miniature window: its title, then what is inside. */
const Drawing = ({ title, children }: { title: string; children: ReactNode }) => (
  <div
    aria-hidden="true"
    className="flex h-[132px] flex-col overflow-hidden rounded-sm border border-edge bg-card text-[12px] text-ink2 select-none"
  >
    <div className="border-b border-edge2 bg-tint px-3 py-1 whitespace-pre text-dim">{title}</div>
    <div className="flex flex-1 flex-col justify-center gap-2 px-3">{children}</div>
  </div>
)

function Step({
  n,
  title,
  drawing,
  children,
}: {
  n: number
  title: string
  drawing: ReactNode
  children: ReactNode
}) {
  return (
    <li className="flex min-w-0 flex-col gap-3 rounded-sm bg-wash p-4">
      <h3 className="flex items-center gap-2.5 text-[15px] font-medium">
        <span className="tnum grid size-7 flex-none place-items-center rounded-full bg-(--primary) text-[14px] text-(--primary-ink)">
          {n}
        </span>
        {title}
      </h3>
      {drawing}
      <div className="text-[14px] leading-relaxed text-ink2">{children}</div>
    </li>
  )
}

/** What to click, in order. */
const Clicks = ({ children }: { children: ReactNode }) => (
  <ol className="list-[lower-alpha] space-y-1 pl-5">{children}</ol>
)

export function AddinInstall({ courseId }: { courseId: string }) {
  const release = useAddinRelease()
  const [busy, setBusy] = useState(false)
  const r = release.data
  const download = async () => {
    setBusy(true)
    try {
      await excelApi.downloadAddin()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "ดาวน์โหลดไม่สำเร็จ")
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="card p-5" aria-labelledby="xl-install">
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <div>
          <h2 id="xl-install" className="text-[17px] font-semibold">
            ยังไม่มีแท็บ CMAS ใน Excel? ติดตั้งครั้งเดียว 4 ขั้น
          </h2>
          <p className="text-[13px] text-dim">
            สำหรับ Excel บน Windows · ใช้ Mac ให้ผู้ดูแลระบบช่วยติดตั้ง · ใช้กับ Excel บนเว็บไม่ได้
          </p>
        </div>
        {courseId && (
          <Link to={`/courses/${courseId}/roster`} className="text-[14px] text-ink2 underline">
            ไม่อยากติดตั้ง? ใช้ไฟล์กรอกคะแนน .xlsm แทน
          </Link>
        )}
      </div>

      <ol className="grid gap-4 md:grid-cols-2 2xl:grid-cols-4">
        <Step
          n={1}
          title="ดาวน์โหลดไฟล์"
          drawing={
            <Drawing title="Documents">
              <span className="flex items-center gap-2">
                <span className="grid h-9 w-7 place-items-center rounded-xs bg-okBg text-ok">
                  X
                </span>
                <span className="text-[13px] text-ink">CMAS.xlam</span>
              </span>
            </Drawing>
          }
        >
          <button
            type="button"
            className="btn btn-primary mb-2 w-full"
            disabled={!r?.sha256 || busy}
            onClick={() => void download()}
          >
            {busy ? "กำลังดาวน์โหลด…" : `ดาวน์โหลด CMAS.xlam${r ? ` (v${r.version})` : ""}`}
          </button>
          {r && !r.sha256
            ? "ยังไม่เปิดให้ดาวน์โหลด — รอผู้ดูแลเผยแพร่ไฟล์"
            : "แล้วย้ายไฟล์จาก Downloads ไปไว้ใน Documents ถ้าลบหรือย้ายไฟล์ภายหลัง แท็บ CMAS จะหาย"}
        </Step>

        <Step
          n={2}
          title="ปลดบล็อกไฟล์"
          drawing={
            <Drawing title="CMAS.xlam Properties">
              <span className="text-dim">Security: This file came from another computer…</span>
              <span className="flex items-center justify-between">
                <Target>☑ Unblock</Target>
                <span className="rounded-xs border border-edge px-3 py-1">OK</span>
              </span>
            </Drawing>
          }
        >
          <Clicks>
            <li>คลิกขวาที่ไฟล์ CMAS.xlam</li>
            <li>
              เลือก <b>Properties</b>
            </li>
            <li>
              ติ๊ก <b>Unblock</b> ด้านล่าง แล้วกด <b>OK</b>
            </li>
          </Clicks>
          <p className="mt-2 text-[13px] text-dim">ไม่เห็นคำว่า Unblock ให้ข้ามไปขั้นที่ 3</p>
        </Step>

        <Step
          n={3}
          title="เพิ่มเข้า Excel"
          drawing={
            <Drawing title="Add-ins">
              <span className="flex items-start justify-between gap-2">
                <span className="flex-1 rounded-xs border border-edge px-2 py-2">
                  <Target>☑ CMAS</Target>
                </span>
                <span className="grid gap-2.5 text-center">
                  <span className="rounded-xs border border-edge px-3 py-1">OK</span>
                  <Target>Browse…</Target>
                </span>
              </span>
            </Drawing>
          }
        >
          <Clicks>
            <li>
              เปิด Excel กด <b>File → Options → Add-ins</b>
            </li>
            <li>
              ด้านล่างสุด กด <b>Go…</b>
            </li>
            <li>
              กด <b>Browse…</b> เลือกไฟล์ CMAS.xlam
            </li>
            <li>
              ดูว่า <b>CMAS</b> มีเครื่องหมายถูก แล้วกด <b>OK</b>
            </li>
          </Clicks>
        </Step>

        <Step
          n={4}
          title="เชื่อมต่อ"
          drawing={
            <Drawing title="Home   Insert   Data   View   CMAS">
              <span className="flex items-center gap-3">
                <Target>เชื่อมต่อ</Target>
                <span>→</span>
                <span className="rounded-xs border border-edge px-2 py-1 font-mono text-[14px] tracking-widest text-ink">
                  ABCD-2345
                </span>
              </span>
            </Drawing>
          }
        >
          <Clicks>
            <li>
              ใน Excel เปิดแท็บ <b>CMAS</b> แล้วกด <b>เชื่อมต่อ</b>
            </li>
            <li>Excel แสดงรหัส 8 ตัว</li>
            <li>
              นำรหัสมากรอกในช่อง <b>รหัสจาก Excel</b> ด้านบนของหน้านี้
            </li>
          </Clicks>
        </Step>
      </ol>

      {r?.sha256 && (
        <details className="mt-4 text-[13px] text-dim">
          <summary className="cursor-pointer">ตรวจว่าไฟล์เป็นของ CMAS จริง (SHA-256)</summary>
          <p className="mt-2">
            เปิด PowerShell ในโฟลเดอร์ที่เก็บไฟล์ แล้วพิมพ์ <code>Get-FileHash CMAS.xlam</code>{" "}
            ต้องได้ค่านี้ ถ้าไม่ตรง อย่าติดตั้งและแจ้งผู้ดูแลระบบ
          </p>
          <p className="mt-1 font-mono text-[12px] break-all">{r.sha256}</p>
        </details>
      )}
    </section>
  )
}

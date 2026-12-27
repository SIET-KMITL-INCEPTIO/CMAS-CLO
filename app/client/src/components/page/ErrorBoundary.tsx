/**
 * What a crash while drawing leaves on screen instead of a white page (#191):
 * a Thai message, a retry and a way back. AppShell puts one around the page and
 * one around the course list, so the rest of the frame keeps working; App puts
 * one around everything, for a crash in the frame itself.
 */
import { Component, type ErrorInfo, type ReactNode } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { useLocation } from "react-router-dom"
import { PageFileError } from "../../lib/pageFile.ts"

type Props = {
  children: ReactNode
  /** The class of the box that crashed, so the message takes its place in the layout. */
  className?: string
  /** Going to another address clears the crash. */
  address: string
  /** Before drawing again: data that broke the page once would break it again. */
  onReset: () => void
}

class Boundary extends Component<Props, { error: unknown }> {
  state = { error: null as unknown }

  static getDerivedStateFromError(error: unknown) {
    return { error: error ?? new Error("unknown") }
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error("page crashed", error, info.componentStack)
  }

  componentDidUpdate(before: Props) {
    if (this.state.error && before.address !== this.props.address) this.setState({ error: null })
  }

  retry = () => {
    // A file that will not load is often one a new release has replaced: only a reload finds the new name.
    if (this.state.error instanceof PageFileError) return window.location.reload()
    this.props.onReset()
    this.setState({ error: null })
  }

  render() {
    if (!this.state.error) return this.props.children
    const file = this.state.error instanceof PageFileError
    return (
      <div className={this.props.className}>
        <div role="alert" className="card m-4 px-6 py-8 text-center">
          <div className="text-[16px] text-ink">
            {file ? "โหลดหน้านี้ไม่สำเร็จ" : "แสดงส่วนนี้ไม่สำเร็จ"}
          </div>
          <div className="mx-auto mt-1.5 max-w-[56ch] text-[14px] text-ink2">
            {file
              ? "ตรวจอินเทอร์เน็ตแล้วลองใหม่ — ถ้าระบบเพิ่งอัปเดต การลองใหม่จะโหลดรุ่นล่าสุดให้"
              : "ลองใหม่อีกครั้ง หากยังไม่หายแจ้งผู้ดูแลระบบ"}
          </div>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            <button type="button" className="btn" onClick={this.retry}>
              ลองใหม่
            </button>
            {/* A plain link: it reloads the app, whatever state the crash left it in. */}
            <a href="/" className="btn">
              กลับหน้าแรก
            </a>
          </div>
        </div>
      </div>
    )
  }
}

export function ErrorBoundary({ children, className }: Pick<Props, "children" | "className">) {
  const { pathname } = useLocation()
  const queryClient = useQueryClient()
  return (
    <Boundary
      className={className}
      address={pathname}
      onReset={() => void queryClient.resetQueries()}
    >
      {children}
    </Boundary>
  )
}

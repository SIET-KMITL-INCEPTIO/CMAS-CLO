/**
 * The one way the client talks to the API (features/README.md: page → hook →
 * xxx.api.ts → here).
 *
 * - Every response is the server's envelope; callers get `data`, or
 *   `{ data, meta }` when they need paging or warnings.
 * - A failed call throws ApiError with the status, the Thai message and the
 *   `errors` detail, and shows nothing itself: a 422 belongs under its field,
 *   a 409 on the cells that collided. Unhandled errors are toasted once, by the
 *   QueryClient in main.tsx.
 * - A request that never reaches the server (offline, server down, blocked)
 *   throws ApiError with status 0 and NETWORK_MESSAGE, never the browser's
 *   English "Failed to fetch" (NFR-10, #69). A cancelled request (AbortError)
 *   is passed on as it is.
 * - The access token lives in memory only. On a 401 the client asks
 *   POST /auth/refresh once (the refresh token is an httpOnly cookie, S-2) and
 *   retries; every request that 401s meanwhile waits for that same refresh.
 * - Only the server refusing that refresh ends the session. No reply, a 429 or
 *   a 5xx says nothing about the session: the call fails and can be retried.
 */
import { API_URL } from "./app.constants.ts"
import { useAuthStore } from "../features/auth/useAuthStore.ts"
import type { Me } from "../types/user.types.ts"

/** A reply with no message of its own (a proxy's page, an empty body): Thai, with what to do. */
export function messageFor(status: number): string {
  if (status === 403) return "คุณไม่มีสิทธิ์ทำรายการนี้ — ติดต่อผู้ดูแลระบบ"
  if (status === 404) return "ไม่พบข้อมูลที่ระบุ — ข้อมูลอาจถูกลบหรือคุณไม่มีสิทธิ์เข้าถึง"
  if (status >= 500) return "ระบบขัดข้อง — ลองใหม่อีกครั้ง หากยังไม่หายแจ้งผู้ดูแลระบบ"
  return "ทำรายการไม่สำเร็จ — ตรวจข้อมูลแล้วลองใหม่"
}

/** Status 0: no reply at all, so the cause is the connection, not the request. */
export const NETWORK_STATUS = 0
export const NETWORK_MESSAGE = "เชื่อมต่อระบบไม่ได้ — ตรวจอินเทอร์เน็ตแล้วลองใหม่"

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly errors?: unknown,
  ) {
    super(message)
    this.name = "ApiError"
  }
}

export type Envelope<T> = { data: T; meta?: Record<string, unknown> }
type Body = BodyInit | object | undefined
type Options = { method?: string; body?: Body; retried?: boolean }

/**
 * This tab, sent as X-Client-Id on every request. The server echoes it in the
 * live "course changed" event, so the tab that wrote does not refetch twice.
 */
export const TAB_ID = crypto.randomUUID()

/**
 * What a refresh got: false when the server refused it (the session is over),
 * or the live account the server read with it (null from an older server,
 * which sent the token alone). Anything else is thrown as an ApiError.
 */
export type Refreshed = false | { me: Me | null }

let refreshing: Promise<Refreshed> | null = null

/** A refresh that hangs would hold the other tabs' turn, so it is given up after this. */
const REFRESH_TIMEOUT_MS = 15_000

/**
 * One tab at a time. All tabs share one refresh cookie and every refresh replaces
 * it; two tabs sending the same one looks like a stolen token to the server, which
 * then ends the session everywhere (S-2). A tab that waited sends the new cookie.
 * Browsers offer locks on https and localhost only; elsewhere it runs unguarded.
 */
async function inTurn(run: () => Promise<Refreshed>): Promise<Refreshed> {
  const locks = navigator.locks as LockManager | null | undefined
  return locks ? await locks.request("cmas-refresh", run) : run()
}

async function askRefresh(): Promise<Refreshed> {
  let res: Response
  try {
    res = await fetch(`${API_URL}/auth/refresh`, {
      method: "POST",
      credentials: "include",
      signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS),
    })
  } catch {
    throw new ApiError(NETWORK_STATUS, NETWORK_MESSAGE)
  }
  const json = (await res.json().catch(() => null)) as {
    data?: { accessToken?: string; user?: Me | null }
    message?: string
  } | null
  const store = useAuthStore.getState()
  if (res.status === 401 || res.status === 403) {
    store.signedOut()
    return false
  }
  const token = json?.data?.accessToken
  if (!res.ok || !token) {
    const status = res.ok ? 502 : res.status
    throw new ApiError(status, json?.message || messageFor(status))
  }
  const me = json.data?.user ?? null
  // The cookie is the browser's, not the tab's: another tab may have signed in as someone else.
  if (me && store.status === "in") store.signedIn(me, token)
  else store.setAccessToken(token)
  return { me }
}

/** Single-flight: ten requests that 401 together cause one refresh. */
export function refreshSession(): Promise<Refreshed> {
  refreshing ??= inTurn(askRefresh).finally(() => {
    // Let the next expiry, fifteen minutes on, start a new refresh.
    setTimeout(() => (refreshing = null), 0)
  })
  return refreshing
}

/** fetch() rejects only when no reply came: say so in Thai. A cancel stays a cancel. */
function offline(err: unknown) {
  if (err instanceof DOMException && err.name === "AbortError") return err
  return new ApiError(NETWORK_STATUS, NETWORK_MESSAGE)
}

const isBodyInit = (b: Body): b is BodyInit =>
  b instanceof FormData || b instanceof Blob || typeof b === "string"

async function send(path: string, { method = "GET", body, retried }: Options): Promise<Response> {
  const token = useAuthStore.getState().accessToken
  const headers: Record<string, string> = { "X-Client-Id": TAB_ID }
  if (token) headers.Authorization = `Bearer ${token}`
  if (body !== undefined && !isBodyInit(body)) headers["Content-Type"] = "application/json"

  let res: Response
  try {
    res = await fetch(`${API_URL}${path}`, {
      method,
      credentials: "include",
      headers,
      body: body === undefined ? undefined : isBodyInit(body) ? body : JSON.stringify(body),
    })
  } catch (err) {
    throw offline(err)
  }

  // The sign-in routes answer 401 for a bad credential; that is not an expired session.
  // /auth/me and /auth/logout do need one: a logout that 401s leaves the cookie alive.
  if (res.status === 401 && !retried && !/^\/auth\/(google|email-link)/.test(path)) {
    if (await refreshSession()) return send(path, { method, body, retried: true })
  }
  return res
}

async function envelope<T>(path: string, options: Options = {}): Promise<Envelope<T>> {
  const res = await send(path, options)
  const json = (await res.json().catch(() => null)) as {
    data?: T
    meta?: Record<string, unknown>
    message?: string
    errors?: unknown
  } | null
  if (!res.ok) {
    throw new ApiError(res.status, json?.message || messageFor(res.status), json?.errors)
  }
  return { data: json?.data as T, meta: json?.meta }
}

/** "export.xlsx" from `filename*=UTF-8''…` first (the Thai name), else `filename="…"`. */
function fileNameOf(res: Response, fallback: string) {
  const cd = res.headers.get("Content-Disposition") ?? ""
  const utf8 = /filename\*=UTF-8''([^;]+)/i.exec(cd)?.[1]
  try {
    if (utf8) return decodeURIComponent(utf8)
  } catch {
    /* malformed: the file is here, so save it under the plain name */
  }
  return /filename="([^"]+)"/i.exec(cd)?.[1] ?? fallback
}

export const apiClient = {
  get: <T>(path: string) => envelope<T>(path).then((r) => r.data),
  /** For lists with paging or writes that return warnings in `meta`. */
  getWithMeta: <T>(path: string) => envelope<T>(path),
  post: <T>(path: string, body?: Body) =>
    envelope<T>(path, { method: "POST", body }).then((r) => r.data),
  postWithMeta: <T>(path: string, body?: Body) => envelope<T>(path, { method: "POST", body }),
  put: <T>(path: string, body?: Body) =>
    envelope<T>(path, { method: "PUT", body }).then((r) => r.data),
  patch: <T>(path: string, body?: Body) =>
    envelope<T>(path, { method: "PATCH", body }).then((r) => r.data),
  delete: <T>(path: string) => envelope<T>(path, { method: "DELETE" }).then((r) => r.data),

  /** An Excel export or template: saved with the server's file name. */
  async download(path: string, fallbackName = "download.xlsx") {
    const res = await send(path, {})
    if (!res.ok) {
      const json = (await res.json().catch(() => null)) as { message?: string } | null
      throw new ApiError(res.status, json?.message || messageFor(res.status))
    }
    // The body streams after the headers: the connection can still drop here.
    const blob = await res.blob().catch((err: unknown) => {
      throw offline(err)
    })
    const url = URL.createObjectURL(blob)
    const a = Object.assign(document.createElement("a"), {
      href: url,
      download: fileNameOf(res, fallbackName),
    })
    a.click()
    URL.revokeObjectURL(url)
  },

  /** An Excel upload: one multipart field named "file" (S-6). */
  upload: <T>(path: string, file: File) => {
    const form = new FormData()
    form.append("file", file)
    return envelope<T>(path, { method: "POST", body: form }).then((r) => r.data)
  },
}

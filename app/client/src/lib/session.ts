/**
 * Starting and ending a session. A reload has no token in memory, so it asks
 * POST /auth/refresh (the httpOnly cookie) for one. The answer carries the
 * live account (the same as GET /auth/me), so a reload is one round trip
 * (NFR-01) — never anything the browser stored.
 */
import type { QueryClient } from "@tanstack/react-query"
import { ApiError, apiClient, refreshSession } from "./apiClient.ts"
import { useAuthStore } from "../features/auth/useAuthStore.ts"
import type { Me } from "../types/user.types.ts"

let resuming: Promise<void> | null = null

/** One run at a time: StrictMode mounts twice in dev and would read /auth/me twice. */
export function resumeSession(): Promise<void> {
  resuming ??= (async () => {
    const store = useAuthStore.getState()
    useAuthStore.setState({ status: "checking" })
    try {
      const refreshed = await refreshSession()
      if (!refreshed) return // refused: refreshSession signed the tab out
      store.signedIn(refreshed.me ?? (await apiClient.get<Me>("/auth/me")))
    } catch (err) {
      // No answer is not a refusal (#174): keep the session and let the user try again.
      if (err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 429)
        store.signedOut()
      else useAuthStore.setState({ status: "unreachable", problem: err })
    }
  })().finally(() => {
    resuming = null
  })
  return resuming
}

/** After POST /auth/google returned a token. */
export async function startSession(accessToken: string) {
  const store = useAuthStore.getState()
  store.setAccessToken(accessToken)
  store.signedIn(await apiClient.get<Me>("/auth/me"), accessToken)
}

const SIGNED_OUT = "signed-out"
const tabs = "BroadcastChannel" in globalThis ? new BroadcastChannel("cmas-session") : null

/** Revokes the refresh token server-side; the access token simply runs out (15 min). */
export async function endSession() {
  await apiClient.post("/auth/logout").catch(() => undefined)
  useAuthStore.getState().signedOut()
  tabs?.postMessage(SIGNED_OUT) // they share the cookie that was just revoked
}

/**
 * Loaded data belongs to the account that loaded it. It goes whenever the session
 * ends — the sign-out button, a refused refresh, another tab's sign-out — and is
 * loaded again when another account takes the session over. Called once, by main.tsx.
 */
export function watchSession(queryClient: QueryClient) {
  const onMessage = (e: MessageEvent) => {
    if (e.data === SIGNED_OUT) useAuthStore.getState().signedOut()
  }
  tabs?.addEventListener("message", onMessage)
  const unsubscribe = useAuthStore.subscribe((now, before) => {
    if (now.status === "out" && before.status !== "out") queryClient.clear()
    else if (now.me && before.me && now.me.id !== before.me.id) void queryClient.resetQueries()
  })
  return () => {
    unsubscribe()
    tabs?.removeEventListener("message", onMessage)
  }
}

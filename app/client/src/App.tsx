import { Suspense, useEffect } from "react"
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation } from "react-router-dom"
import { Toaster } from "sonner"
import { AppShell } from "./components/shell/AppShell.tsx"
import { useAuthStore } from "./features/auth/useAuthStore.ts"
import { CourseLayout } from "./features/courses/CourseLayout.tsx"
import { useLiveUpdates } from "./features/events/useLiveUpdates.ts"
import { resumeSession } from "./lib/session.ts"
import { appRoutes, courseRoutes, preloadPage, publicRoutes } from "./pages.config.ts"
import { ErrorBoundary } from "./components/page/ErrorBoundary.tsx"
import { Loading } from "./components/page/Loading.tsx"
import { PageState } from "./components/page/PageState.tsx"

const FullLoading = () => <Loading className="min-h-screen justify-center" />

/** Signed-in routes only. A reload resumes the session from the refresh cookie first. */
function RequireSession() {
  const status = useAuthStore((s) => s.status)
  const problem = useAuthStore((s) => s.problem)
  const location = useLocation()
  useLiveUpdates()
  if (status === "checking") return <FullLoading />
  if (status === "unreachable")
    return (
      <main className="mx-auto max-w-md px-4 py-16">
        <PageState loading={false} error={problem} onRetry={() => void resumeSession()} what="ระบบ">
          {null}
        </PageState>
      </main>
    )
  if (status === "out")
    return <Navigate to="/auth/login" replace state={{ from: location.pathname }} />
  return <Outlet />
}

export default function App() {
  useEffect(() => {
    preloadPage(window.location.pathname)
    void resumeSession()
  }, [])

  return (
    <BrowserRouter>
      <Toaster
        position="bottom-right"
        toastOptions={{ unstyled: true, classNames: { toast: "toast", error: "bad" } }}
      />
      <ErrorBoundary>
        <Suspense fallback={<FullLoading />}>
          <Routes>
            {publicRoutes.map(({ path, element: Page }) => (
              <Route key={path} path={path} element={<Page />} />
            ))}
            <Route element={<RequireSession />}>
              <Route element={<AppShell />}>
                {appRoutes.map(({ path, element: Page }) => (
                  <Route key={path} path={path} element={<Page />} />
                ))}
                <Route path="/courses/:courseId" element={<CourseLayout />}>
                  {courseRoutes.map(({ path, element: Page }) =>
                    path === "" ? (
                      <Route key="index" index element={<Page />} />
                    ) : (
                      <Route key={path} path={path} element={<Page />} />
                    ),
                  )}
                </Route>
                <Route path="*" element={<Navigate to="/" replace />} />
              </Route>
            </Route>
          </Routes>
        </Suspense>
      </ErrorBoundary>
    </BrowserRouter>
  )
}

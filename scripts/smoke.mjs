// Post-deploy smoke test (docs/markdown/dev/architecture/deploy.md).
//
//   node scripts/smoke.mjs <api-origin> [client-origin]
//
// Needs no account and writes nothing. It cannot sign in (Google only), so it does not
// prove the server reaches its database: sign in once by hand after a deploy.

const trim = (url) => (url ?? "").replace(/\/+$/, "")
const api = trim(process.argv[2])
const client = trim(process.argv[3])
const WAIT_MS = Number(process.env.SMOKE_WAIT_MS ?? 120_000)

if (!api) {
  console.error("usage: node scripts/smoke.mjs <api-origin> [client-origin]")
  process.exit(2)
}

const get = (url, init) => fetch(url, { signal: AbortSignal.timeout(10_000), ...init })

/** A new release may take a while to answer: retry health until it does. */
async function waitForHealth() {
  const deadline = Date.now() + WAIT_MS
  for (;;) {
    try {
      const res = await get(`${api}/api/v1/health`)
      if (res.ok) return
    } catch {
      // not listening yet
    }
    if (Date.now() > deadline) throw new Error(`${api} did not become healthy in ${WAIT_MS} ms`)
    await new Promise((resolve) => setTimeout(resolve, 3000))
  }
}

let failed = 0
async function check(name, run) {
  try {
    await run()
    console.log(`ok    ${name}`)
  } catch (err) {
    failed++
    console.log(`FAIL  ${name}: ${err.message}`)
  }
}

const expect = (actual, wanted, what) => {
  if (actual !== wanted) throw new Error(`${what}: expected ${wanted}, got ${actual}`)
}
const isHtml = async (url) => {
  const res = await get(url)
  expect(res.status, 200, "status")
  expect(res.headers.get("content-type")?.includes("text/html"), true, "HTML content type")
  expect(res.headers.get("x-content-type-options"), "nosniff", "x-content-type-options")
}

await waitForHealth()

await check("API health answers", async () => {
  const res = await get(`${api}/api/v1/health`)
  expect(res.status, 200, "status")
  expect(res.headers.get("x-content-type-options"), "nosniff", "x-content-type-options")
})
await check("a protected route refuses an anonymous caller", async () => {
  expect((await get(`${api}/api/v1/users`)).status, 401, "status")
})

if (client) {
  await check("client serves the app", () => isHtml(`${client}/`))
  await check("a deep link survives a reload", () => isHtml(`${client}/courses/smoke`))
  await check("the API is served on the client's origin", async () => {
    const res = await get(`${client}/api/v1/health`)
    expect(res.status, 200, "status")
    expect(res.headers.get("content-type")?.includes("application/json"), true, "JSON")
  })
  // 401 = the origin was accepted and there is no cookie. 403 = the server's CORS_ORIGIN
  // is not this client's origin, and every reload would sign the user out.
  await check("session refresh accepts the client's origin", async () => {
    const res = await get(`${client}/api/v1/auth/refresh`, {
      method: "POST",
      headers: { Origin: new URL(client).origin },
    })
    expect(res.status, 401, "status")
  })
}

// Not process.exit(): on Windows it aborts while fetch's sockets are still closing.
process.exitCode = failed ? 1 : 0

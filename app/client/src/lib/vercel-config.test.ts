import { afterEach, describe, expect, it, vi } from "vitest"
import dockerfile from "../../Dockerfile.prod?raw"

type Rule = { source: string; destination: string }
type HeaderRule = { source: string; headers: { key: string; value: string }[] }
type VercelModule = {
  config: { buildCommand: string; rewrites: Rule[]; headers: HeaderRule[] }
}

// A variable path: vercel.mjs sits outside src and has no types.
const CONFIG_PATH = "../../vercel.mjs"

async function load(apiOrigin: string): Promise<VercelModule> {
  vi.resetModules()
  vi.stubEnv("API_ORIGIN", apiOrigin)
  return (await import(/* @vite-ignore */ CONFIG_PATH)) as VercelModule
}

afterEach(() => vi.unstubAllEnvs())

describe("vercel.mjs", () => {
  it("serves the API on the page's origin, so the SameSite=Strict cookie is sent", async () => {
    const { config } = await load("https://api.example.test/")

    expect(config.buildCommand).toContain("VITE_API_URL=/ ")
    // Order matters: the fallback would otherwise answer API calls with index.html.
    expect(config.rewrites).toEqual([
      { source: "/api/:path*", destination: "https://api.example.test/api/:path*" },
      { source: "/(.*)", destination: "/index.html" },
    ])
  })

  it("sends the same security headers as the nginx image", async () => {
    const { config } = await load("https://api.example.test")
    const nginx = [...dockerfile.matchAll(/^add_header (\S+) "([^"]*)" always;$/gm)].map(
      ([, key, value]) => ({ key, value }),
    )
    expect(nginx.map((h) => h.key)).toContain("Content-Security-Policy-Report-Only")
    expect(config.headers.find((h) => h.source === "/(.*)")?.headers).toEqual(nginx)
  })

  it.each(["", "http://api.example.test", "https://api.example.test/api/v1"])(
    "fails the build when API_ORIGIN is %j",
    async (value) => {
      await expect(load(value)).rejects.toThrow("API_ORIGIN")
    },
  )
})

import { describe, expect, it } from "vitest"
import { envSchema } from "./env.schema.js"

const valid = {
  DATABASE_URL: "postgresql://postgres:pw@db.example.supabase.co:5432/postgres",
  JWT_SECRET: "a".repeat(32),
  GOOGLE_CLIENT_ID: "test-client-id.apps.googleusercontent.com",
}

describe("envSchema", () => {
  it("applies documented defaults when optional vars are absent", () => {
    const env = envSchema.parse(valid)

    expect(env.NODE_ENV).toBe("development")
    expect(env.PORT).toBe(3001)
    expect(env.JWT_ACCESS_EXPIRES_IN).toBe("15m")
    expect(env.JWT_REFRESH_EXPIRES_IN).toBe("7d")
    expect(env.CORS_ORIGIN).toBe("http://localhost:5173")
    expect(env.RATE_LIMIT_MAX).toBe(1200)
    expect(env.RATE_LIMIT_WINDOW).toBe("1 minute")
    expect(env.RATE_LIMIT_EXCEL_MAX).toBe(1200)
    expect(env.TRUST_PROXY).toBe(false)
    expect(env.INSTITUTION_EMAIL_DOMAIN).toBe("kmitl.ac.th")
    expect(env.ADMIN_EMAILS).toEqual([])
  })

  it("reads TRUST_PROXY as Fastify's trustProxy: a flag, a hop count or addresses", () => {
    const read = (TRUST_PROXY: string) => envSchema.parse({ ...valid, TRUST_PROXY }).TRUST_PROXY
    expect(read("true")).toBe(true)
    expect(read("false")).toBe(false)
    expect(read("1")).toBe(1)
    expect(read(" 10.0.0.0/8,127.0.0.1 ")).toBe("10.0.0.0/8,127.0.0.1")
  })

  it("splits ADMIN_EMAILS into trimmed, lower-case addresses", () => {
    const env = envSchema.parse({ ...valid, ADMIN_EMAILS: " A@Gmail.com, ,b@kmitl.ac.th " })

    expect(env.ADMIN_EMAILS).toEqual(["a@gmail.com", "b@kmitl.ac.th"])
  })

  it("requires GOOGLE_CLIENT_ID", () => {
    const withoutGoogleClientId: Record<string, unknown> = { ...valid }
    delete withoutGoogleClientId.GOOGLE_CLIENT_ID
    expect(envSchema.safeParse(withoutGoogleClientId).success).toBe(false)
  })

  it("rejects a JWT_SECRET shorter than 32 characters", () => {
    const result = envSchema.safeParse({ ...valid, JWT_SECRET: "too-short" })

    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.issues[0]?.message).toContain("at least 32 characters")
    }
  })

  it("requires DATABASE_URL", () => {
    expect(envSchema.safeParse({ JWT_SECRET: valid.JWT_SECRET }).success).toBe(false)
  })

  it("rejects an empty DATABASE_URL", () => {
    expect(envSchema.safeParse({ ...valid, DATABASE_URL: "" }).success).toBe(false)
  })

  it("coerces numeric vars supplied as strings, as process.env always does", () => {
    const env = envSchema.parse({ ...valid, PORT: "8080", RATE_LIMIT_MAX: "50" })

    expect(env.PORT).toBe(8080)
    expect(env.RATE_LIMIT_MAX).toBe(50)
  })

  it("rejects an unknown NODE_ENV", () => {
    expect(envSchema.safeParse({ ...valid, NODE_ENV: "staging" }).success).toBe(false)
  })

  it("refuses an unencrypted database or browser origin in production", () => {
    const prod = { ...valid, NODE_ENV: "production", CORS_ORIGIN: "https://cmas.example.ac.th" }
    expect(() => envSchema.parse(prod)).toThrow(/sslmode=require/)
    expect(() =>
      envSchema.parse({
        ...prod,
        DATABASE_URL: `${valid.DATABASE_URL}?sslmode=require`,
        CORS_ORIGIN: "http://x",
      }),
    ).toThrow(/https/)
    expect(
      envSchema.parse({ ...prod, DATABASE_URL: `${valid.DATABASE_URL}?sslmode=require` }).NODE_ENV,
    ).toBe("production")
  })
})

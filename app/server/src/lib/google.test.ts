import { generateKeyPair, SignJWT, type JWTPayload } from "jose"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { isInstitutionDomain, isInstitutionEmail, verifyGoogleIdToken } from "./google.js"

const env = vi.hoisted(() => ({ GOOGLE_CLIENT_ID: "our-client", INSTITUTION_EMAIL_DOMAIN: "" }))
vi.mock("./env.js", () => ({ env }))

// Google's key endpoint is replaced by a local key pair; signature, iss, aud and
// expiry are still checked by the real jose.
const keys = vi.hoisted(() => ({ publicKey: undefined as unknown, urls: [] as string[] }))
vi.mock("jose", async (importOriginal) => ({
  ...(await importOriginal<typeof import("jose")>()),
  createRemoteJWKSet: (url: URL) => {
    keys.urls.push(url.href)
    return () => Promise.resolve(keys.publicKey)
  },
}))

const google = await generateKeyPair("RS256")
const stranger = await generateKeyPair("RS256")
keys.publicKey = google.publicKey

type Options = { iss?: string; aud?: string; exp?: string; key?: typeof google.privateKey }
const token = (claims: JWTPayload, o: Options = {}) =>
  new SignJWT(claims)
    .setProtectedHeader({ alg: "RS256" })
    .setIssuer(o.iss ?? "https://accounts.google.com")
    .setAudience(o.aud ?? "our-client")
    .setExpirationTime(o.exp ?? "5m")
    .sign(o.key ?? google.privateKey)

const claims = { sub: "g-1", email: "a@kmitl.ac.th" }

beforeEach(() => {
  env.INSTITUTION_EMAIL_DOMAIN = "Kmitl.ac.th"
})

describe("verifyGoogleIdToken (FR-08)", () => {
  it("takes its signing keys from Google", () => {
    expect(keys.urls).toEqual(["https://www.googleapis.com/oauth2/v3/certs"])
  })

  it("returns the verified claims", async () => {
    const t = await token({ ...claims, email_verified: true, name: "Ann", hd: "kmitl.ac.th" })
    expect(await verifyGoogleIdToken(t)).toEqual({
      sub: "g-1",
      email: "a@kmitl.ac.th",
      emailVerified: true,
      name: "Ann",
      hd: "kmitl.ac.th",
    })
  })

  it("accepts Google's issuer without the scheme too", async () => {
    const t = await token(claims, { iss: "accounts.google.com" })
    await expect(verifyGoogleIdToken(t)).resolves.toMatchObject({ sub: "g-1" })
  })

  it("treats only a boolean true as a verified email, and drops mistyped optional claims", async () => {
    const t = await token({ ...claims, email_verified: "true", name: 1, hd: false })
    const out = await verifyGoogleIdToken(t)
    expect(out.emailVerified).toBe(false)
    expect(out.name).toBeUndefined()
    expect(out.hd).toBeUndefined()
  })

  it.each([
    ["another client's audience", { aud: "someone-else" }],
    ["another issuer", { iss: "https://evil.example" }],
    ["an expired token", { exp: "-1m" }],
    ["a key that is not Google's", { key: stranger.privateKey }],
  ])("refuses %s", async (_, options) => {
    await expect(verifyGoogleIdToken(await token(claims, options))).rejects.toThrow()
  })

  it.each([
    ["no email", { sub: "g-1" }],
    ["no subject", { email: "a@kmitl.ac.th" }],
  ])("refuses a signed token with %s", async (_, partial) => {
    await expect(verifyGoogleIdToken(await token(partial))).rejects.toThrow(
      "missing required claims",
    )
  })
})

describe("institution domain (FR-07, FR-08)", () => {
  const user = (email: string, hd?: string) => ({ sub: "1", email, emailVerified: true, hd })

  it("matches the exact email domain, ignoring case on both sides", () => {
    expect(isInstitutionEmail("A@KMITL.AC.TH")).toBe(true)
    expect(isInstitutionEmail("a@it.kmitl.ac.th")).toBe(false)
    expect(isInstitutionEmail("a@notkmitl.ac.th")).toBe(false)
    expect(isInstitutionEmail("kmitl.ac.th@gmail.com")).toBe(false)
  })

  it("accepts a matching Workspace hd whatever the email says", () => {
    expect(isInstitutionDomain(user("a@alias.example", "KMITL.ac.th"))).toBe(true)
  })

  it("falls back to the email when hd is absent or differs", () => {
    expect(isInstitutionDomain(user("a@kmitl.ac.th"))).toBe(true)
    expect(isInstitutionDomain(user("a@kmitl.ac.th", "other.example"))).toBe(true)
    expect(isInstitutionDomain(user("a@gmail.com", "other.example"))).toBe(false)
    expect(isInstitutionDomain(user("a@gmail.com"))).toBe(false)
  })
})

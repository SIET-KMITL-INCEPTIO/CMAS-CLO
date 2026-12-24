import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createMailer, type Mail } from "./mailer.js"

const env = vi.hoisted(() => ({
  SMTP_URL: undefined as string | undefined,
  NODE_ENV: "development",
  MAIL_FROM: "CMAS <no-reply@example.test>",
}))
vi.mock("./env.js", () => ({ env }))

const smtp = vi.hoisted(() => {
  const sendMail = vi.fn()
  return { sendMail, createTransport: vi.fn(() => ({ sendMail })) }
})
vi.mock("nodemailer", () => ({ default: { createTransport: smtp.createTransport } }))

const mail: Mail = { to: "a@example.test", subject: "Sign in", text: "link: x", html: "<a>x</a>" }

beforeEach(() => {
  env.SMTP_URL = undefined
  env.NODE_ENV = "development"
  vi.clearAllMocks()
})
afterEach(() => void vi.restoreAllMocks())

describe("createMailer", () => {
  it("sends through SMTP_URL, from MAIL_FROM, even in production", async () => {
    env.SMTP_URL = "smtps://u:p@mail.example.test:465"
    env.NODE_ENV = "production"
    const log = vi.spyOn(console, "info").mockImplementation(() => {})
    await createMailer()!.send(mail)
    expect(smtp.createTransport).toHaveBeenCalledWith(env.SMTP_URL)
    expect(smtp.sendMail).toHaveBeenCalledWith({ from: env.MAIL_FROM, ...mail })
    expect(log).not.toHaveBeenCalled()
  })

  it("lets an SMTP failure reach the caller", async () => {
    env.SMTP_URL = "smtp://mail.example.test"
    smtp.sendMail.mockRejectedValueOnce(new Error("refused"))
    await expect(createMailer()!.send(mail)).rejects.toThrow("refused")
  })

  it("has no mailer in production without SMTP", () => {
    env.NODE_ENV = "production"
    expect(createMailer()).toBeNull()
  })

  it.each(["development", "test"])("logs the mail instead in %s", async (mode) => {
    env.NODE_ENV = mode
    const log = vi.spyOn(console, "info").mockImplementation(() => {})
    await createMailer()!.send(mail)
    expect(smtp.createTransport).not.toHaveBeenCalled()
    const line = String(log.mock.calls[0]![0])
    for (const part of [mail.to, mail.subject, mail.text]) expect(line).toContain(part)
  })
})

import type { FastifyInstance } from "fastify"
import { AuthController } from "./auth.controller.js"
import { AuthService } from "./auth.service.js"
import { EmailLinkRepository } from "./email-link.repository.js"
import { EmailLinkService } from "./email-link.service.js"
import { env } from "../../lib/env.js"
import { createMailer } from "../../lib/mailer.js"
import { failureLimit } from "../../middlewares/rate-limit.js"
import { RefreshTokenRepository } from "./refresh-token.repository.js"
import { SessionService } from "./session.service.js"
import { AuthEventRepository } from "../users/auth-event.repository.js"
import { UserRepository } from "../users/user.repository.js"

// Asking for a link is never a "failure", so it has a plain per-IP limit. It sends mail:
// tighter than the API as a whole, yet enough for a department behind one campus IP.
// The same address gets one link per 60 seconds whatever this says (FR-07).
const LINK_LIMIT = { max: 30, timeWindow: "15 minutes" }
// A refresh happens on every page load and every 15 minutes per open tab.
const REFRESH_LIMIT = { max: env.AUTH_REFRESH_LIMIT_MAX, timeWindow: "15 minutes" }

// /google, /email-link* and /refresh are unauthenticated on purpose — they ARE how a session starts (FR-07, FR-08, S-2).
export async function authRoutes(app: FastifyInstance) {
  // FR-04: 5 failed sign-ins per IP, over both ways to sign in.
  const failures = failureLimit(app, 5, "15 minutes")
  const users = new UserRepository()
  const events = new AuthEventRepository()
  const controller = new AuthController(
    new AuthService(users, undefined, events),
    new SessionService(new RefreshTokenRepository(), users, events),
    new EmailLinkService(
      users,
      new EmailLinkRepository(),
      createMailer(),
      undefined,
      undefined,
      // Never the address or the link: the message only (see EmailLinkService).
      (err) => app.log.error("sign-in link email failed: %s", (err as Error).message),
    ),
  )

  app.post("/google", { config: { access: "public" }, ...failures }, controller.loginWithGoogle)
  app.post(
    "/email-link",
    { config: { access: "public", rateLimit: LINK_LIMIT } },
    controller.requestEmailLink,
  )
  app.post(
    "/email-link/verify",
    { config: { access: "public" }, ...failures },
    controller.verifyEmailLink,
  )
  app.post(
    "/refresh",
    { config: { access: "public", rateLimit: REFRESH_LIMIT } },
    controller.refresh,
  )
  app.post("/logout", { config: { access: "authenticated" } }, controller.logout)
  app.get("/me", { config: { access: "authenticated" } }, controller.me)
  app.patch("/me", { config: { access: "authenticated" } }, controller.updateMe)
}

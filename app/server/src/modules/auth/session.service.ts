/**
 * Sessions after sign-in (D-2, S-2): the refresh token lives in an httpOnly
 * cookie and in the RefreshToken table as a hash, rotates on every use, and
 * dies on logout. The access token is not revocable — it simply runs out
 * (15 minutes), and the access hook re-reads the User row on every request anyway.
 */
import { env } from "../../lib/env.js"
import { signAccessToken, signRefreshToken, verifyRefreshToken } from "../../lib/jwt.js"
import type { AuthEventRepository } from "../users/auth-event.repository.js"
import type { UserRepository } from "../users/user.repository.js"
import { toMe, type Me } from "./auth.service.js"
import type { RefreshTokenRepository } from "./refresh-token.repository.js"

const UNIT_MS = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 } as const

/** "7d" / "15m" / "3600s" → milliseconds. The env schema already constrains the format. */
export function durationMs(value: string): number {
  const match = /^(\d+)\s*([smhd])$/.exec(value.trim())
  if (!match) throw new Error(`Unreadable duration "${value}"`)
  return Number(match[1]) * UNIT_MS[match[2] as keyof typeof UNIT_MS]
}

export const REFRESH_TTL_MS = durationMs(env.JWT_REFRESH_EXPIRES_IN)

type RefreshResult =
  | { outcome: "ok"; user: Me; accessToken: string; refreshToken: string }
  // One answer for every failure: missing, forged, expired, revoked, reused, account off.
  | { outcome: "invalid" }

export class SessionService {
  constructor(
    private readonly tokens: RefreshTokenRepository,
    private readonly users: Pick<UserRepository, "findProfile">,
    private readonly events: AuthEventRepository,
  ) {}

  /** A successful sign-in: store the refresh token's hash as a new family. */
  async start(
    userId: string,
    refreshToken: string,
    via: "LOGIN_GOOGLE" | "LOGIN" = "LOGIN_GOOGLE",
  ) {
    await this.tokens.create(userId, refreshToken, null, new Date(Date.now() + REFRESH_TTL_MS))
    await this.events.record(
      userId,
      userId,
      via,
      via === "LOGIN" ? "เข้าสู่ระบบด้วยลิงก์อีเมล" : undefined,
    )
  }

  /** UC 1.6: an account made by opening an email link (FR-07). */
  async registered(userId: string, pending: boolean) {
    await this.events.record(
      userId,
      userId,
      "REGISTER",
      pending
        ? "ลงทะเบียนด้วยลิงก์อีเมลนอกโดเมนคณะ · รอผู้ดูแลระบบอนุมัติ"
        : "ลงทะเบียนด้วยลิงก์อีเมล",
    )
  }

  async refresh(presented: string | undefined): Promise<RefreshResult> {
    if (!presented) return { outcome: "invalid" }
    let claimed: string
    try {
      claimed = (await verifyRefreshToken(presented)).sub // S-1: a refresh token, signed by us, not expired
    } catch {
      return { outcome: "invalid" }
    }

    // NFR-01: side by side, and the account once. It is also the answer's `user`,
    // so a reload needs no GET /auth/me and this route no second read.
    const [row, account] = await Promise.all([
      this.tokens.findByToken(presented),
      this.users.findProfile(claimed),
    ])
    if (!row || row.userId !== claimed) return { outcome: "invalid" }
    if (row.revokedAt) {
      await this.tokens.revokeFamily(row.familyId)
      return { outcome: "invalid" }
    }
    if (row.expiresAt <= new Date()) return { outcome: "invalid" }

    // NFR-19: the live row decides, not the role claim inside the token.
    if (!account || !account.isActive || account.status !== "ACTIVE") {
      await this.tokens.revokeFamily(row.familyId)
      return { outcome: "invalid" }
    }

    const payload = { sub: account.id, role: account.role }
    const [accessToken, refreshToken] = await Promise.all([
      signAccessToken(payload),
      signRefreshToken(payload),
    ])
    const rotated = await this.tokens.rotate(
      row.id,
      account.id,
      row.familyId,
      refreshToken,
      new Date(Date.now() + REFRESH_TTL_MS),
    )
    if (!rotated) {
      await this.tokens.revokeFamily(row.familyId) // lost a race with the same token: reuse
      return { outcome: "invalid" }
    }
    return { outcome: "ok", user: toMe(account), accessToken, refreshToken }
  }

  /** Revokes this browser's refresh token. Access tokens already issued run out on their own. */
  async end(userId: string, presented: string | undefined) {
    if (presented) {
      const row = await this.tokens.findByToken(presented)
      if (row && row.userId === userId) await this.tokens.revokeFamily(row.familyId)
    }
    await this.events.record(userId, userId, "LOGOUT")
  }
}

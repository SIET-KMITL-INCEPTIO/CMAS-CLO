/**
 * Deletes sign-in tokens past their expiry: refresh tokens, email links and
 * Excel links. Each is refused once expired, so the rows only take up space
 * and keep a record of who signed in when longer than needed. (Excel device
 * codes are swept when a new one is issued: excel-device-code.repository.ts.)
 */
import { ExcelLinkRepository } from "../excel/excel-link.repository.js"
import { EmailLinkRepository } from "./email-link.repository.js"
import { RefreshTokenRepository } from "./refresh-token.repository.js"

const EVERY_MS = 6 * 60 * 60_000

type Store = { deleteExpired(now?: Date): Promise<number> }
type Log = { info(o: object, msg: string): void; error(o: object, msg: string): void }

const STORES = (): Record<string, Store> => ({
  refreshTokens: new RefreshTokenRepository(),
  emailLinks: new EmailLinkRepository(),
  excelLinks: new ExcelLinkRepository(),
})

/** One pass. A table that fails is logged and does not stop the others. */
export async function sweepExpiredTokens(log: Log, stores = STORES(), now = new Date()) {
  const deleted: Record<string, number> = {}
  for (const [name, store] of Object.entries(stores)) {
    try {
      deleted[name] = await store.deleteExpired(now)
    } catch (err) {
      log.error({ err: { name: (err as Error).name }, table: name }, "could not sweep tokens")
    }
  }
  if (Object.values(deleted).some((n) => n > 0)) log.info(deleted, "expired tokens deleted")
  return deleted
}

/** At start and every 6 hours. `unref`: the timer never keeps a stopping server alive. */
export function startTokenSweep(log: Log, sweep = sweepExpiredTokens) {
  void sweep(log)
  const timer = setInterval(() => void sweep(log), EVERY_MS)
  timer.unref()
  return () => clearInterval(timer)
}

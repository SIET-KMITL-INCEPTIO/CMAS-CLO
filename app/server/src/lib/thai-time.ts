/**
 * "2026-12-11 15:21" in Thai time. The server may run in UTC, so a date or a stamp a
 * person reads cannot come from toISOString().
 */
const thai = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Bangkok",
  dateStyle: "short",
  timeStyle: "short",
})

export const thaiDateTime = (at = new Date()) => thai.format(at)

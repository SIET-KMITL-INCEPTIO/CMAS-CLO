/** Timestamps arrive in UTC; the screens show Thai time, whatever zone the browser is in. */
const thai = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Bangkok",
  dateStyle: "short",
  timeStyle: "short",
})

/** "2026-12-11 15:21" */
export const formatDateTime = (iso: string) => thai.format(new Date(iso))

/** "2026-12-11" */
export const formatDate = (iso: string) => formatDateTime(iso).slice(0, 10)

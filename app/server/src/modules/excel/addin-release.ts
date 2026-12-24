/**
 * The add-in release the server tells Excel about. The add-in only compares
 * versions and tells the instructor a new one exists; it never downloads or
 * runs code from the server (no auto-update).
 *
 * The add-in is not code-signed (no certificate yet), so the SHA-256 is how an
 * instructor checks that the file they installed is the one CMAS published.
 * Update both fields together when a new CMAS.xlam is released, from the
 * output of `python scripts/build-excel-addin.py package`. sha256 stays null
 * until a build has been made in Excel and checked (app/excel-addin/README.md).
 * `version` must equal CMAS_ADDIN_VERSION in src/modCmasInfo.bas (tested).
 */
export const ADDIN_RELEASE = {
  version: "0.4.0",
  sha256: "4088e562571751b157a3eb5fc05dcb8ef8c8cf127f127e5a0666b6689e888afe" as string | null,
  /** Desktop only: Excel on the web cannot run VBA. */
  platforms: ["windows", "mac"] as const,
}

/** Where the released file lives in the repo (committed; `dist/` is git-ignored). */
export const ADDIN_FILE = new URL("../../../../excel-addin/release/CMAS.xlam", import.meta.url)
export const ADDIN_FILE_NAME = "CMAS.xlam"
export const ADDIN_MIME = "application/vnd.ms-excel.addin.macroEnabled.12"

/**
 * The score workbook: the same VBA as the add-in, saved in Excel as an .xlsm
 * (app/excel-addin/README.md, "Build the score workbook"). The server stamps a
 * copy per download with the course, the CMAS address and a one-time ticket,
 * so the file connects itself when opened. The bytes served differ per
 * download; the SHA-256 here is of the template, checked before every stamp.
 * `version` must equal CMAS_ADDIN_VERSION in src/modCmasInfo.bas (tested): it
 * is the newest VBA, which the add-in above may lag behind.
 */
export const WORKBOOK_RELEASE = {
  version: "0.4.0",
  sha256: "2eab0d845b54bc4abbc8b1f6813ae4c021e07122ea53892118cea0af888366c8" as string | null,
}
export const WORKBOOK_TEMPLATE = new URL(
  "../../../../excel-addin/release/CMAS-template.xlsm",
  import.meta.url,
)
export const WORKBOOK_MIME = "application/vnd.ms-excel.sheet.macroEnabled.12"

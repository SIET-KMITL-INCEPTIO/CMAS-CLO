/** A page's own JavaScript file did not arrive: offline, or replaced by a newer release. */
export class PageFileError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause })
    this.name = "PageFileError"
  }
}

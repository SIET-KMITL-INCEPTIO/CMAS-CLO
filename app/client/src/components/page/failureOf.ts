type Query = { error: unknown; data: unknown; refetch: () => unknown }

/**
 * For PageState: why a page has nothing to show, or null. A page reads several
 * queries, and one that failed must not pass for an empty list ("ยังไม่มี CLO").
 * A failed refresh of data already on screen is no failure of the page.
 */
export function failureOf(...queries: Query[]) {
  const failed = queries.filter((q) => q.error && q.data === undefined)
  if (failed.length === 0) return null
  return {
    loading: false,
    error: failed[0]!.error,
    onRetry: () => failed.forEach((q) => void q.refetch()),
  }
}

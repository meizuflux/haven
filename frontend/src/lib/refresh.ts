/**
 * Advance the dashboard's "last synced" time only when at least one collection
 * request succeeded. A poll where every request failed did not sync anything.
 */
export function nextSyncTime(
  results: readonly PromiseSettledResult<unknown>[],
  previous: string | null,
  now: string = new Date().toISOString(),
): string | null {
  return results.some((result) => result.status === 'fulfilled') ? now : previous
}

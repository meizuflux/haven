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

export type SectionState = 'loading' | 'live' | 'stale' | 'unavailable'

/**
 * A section is only "live" after a successful read with no current error.
 * A later failure keeps the cached rows but marks them stale; without a prior
 * success the section is unavailable rather than empty.
 */
export function sectionState(loaded: boolean, error: string | null | undefined): SectionState {
  if (error != null) return loaded ? 'stale' : 'unavailable'
  return loaded ? 'live' : 'loading'
}

/**
 * Ignore a response that belongs to another disaster or an older request than
 * the latest one, so a slow poll cannot overwrite a newer snapshot.
 */
export function isCurrentResponse(
  requestedDisasterId: string | null,
  currentDisasterId: string | null,
  responseSeq: number,
  latestSeq: number,
): boolean {
  return requestedDisasterId === currentDisasterId && responseSeq === latestSeq
}

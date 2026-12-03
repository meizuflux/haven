import type { HurricanePhase, HurricaneStatus } from '../api/types'

/** A phase the dashboard can show, including a failed status request. */
export type HurricanePhaseState = HurricanePhase | 'unavailable'

/**
 * Resolve the phase shown by the dashboard from the latest status request.
 *
 * The phase is only `peace` or `active` from a status object returned for the
 * selected disaster. A failed request, or a completed request without a usable
 * status, is `unavailable` and never peace, even when an older successful
 * response is still cached. While the first request for the current disaster
 * is in flight the phase is unknown (null).
 */
export function resolveHurricanePhase(
  status: HurricaneStatus | null,
  disasterId: string | null,
  loaded: boolean,
  error: string | null | undefined,
): HurricanePhaseState | null {
  // Any non-null error is a failure, including an empty string.
  if (error !== null && error !== undefined) return 'unavailable'

  if (status) {
    if (disasterId && status.disaster_id === disasterId) return status.phase
    // A status for another disaster, or one requested before a selection was
    // available, is stale state rather than a phase for the current disaster.
    return loaded ? 'unavailable' : null
  }

  // Both clients return a HurricaneStatus object (peace is synthesized), so a
  // completed request with no status object is not evidence of peace.
  return loaded ? 'unavailable' : null
}

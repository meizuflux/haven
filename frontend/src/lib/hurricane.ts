import type { HurricanePhase, HurricaneStatus } from '../api/types'

/** A phase the dashboard can show, including a failed status request. */
export type HurricanePhaseState = HurricanePhase | 'unavailable'

/**
 * Resolve the phase shown by the dashboard from the latest status request.
 *
 * The phase is only `peace` or `active` when the latest request for the
 * selected disaster succeeded. A failed request is `unavailable`, never peace,
 * even when an older successful response is still cached. While the first
 * request for the current disaster is in flight the phase is unknown (null).
 * A successful response with no stored status row is peace.
 */
export function resolveHurricanePhase(
  status: HurricaneStatus | null,
  disasterId: string | null,
  loaded: boolean,
  error: string | null | undefined,
): HurricanePhaseState | null {
  if (error) return 'unavailable'

  if (status) {
    if (disasterId && status.disaster_id === disasterId) return status.phase
    // A status for another disaster, or one requested before a selection was
    // available, is stale state rather than a phase for the current disaster.
    return loaded ? 'unavailable' : null
  }

  return loaded ? 'peace' : null
}

/** True only when a successful status request produced a phase we can act on. */
export function isKnownHurricanePhase(
  phase: HurricanePhaseState | null,
): phase is HurricanePhase {
  return phase === 'peace' || phase === 'active'
}

import type { EvacuationPreview, SolverDiagnostics, SolverStage } from '../api/types'

// Allocation drafts and solver diagnostics are additive API fields from issues
// #08 and #19. The generated schema does not know them yet, so the dashboard
// keeps local types here. Request handling stays in the existing transport
// (`live.request`); this module never talks to the network itself.
export type AllocationMove = {
  family_id: string
  from_shelter_id: string | null
  to_shelter_id: string | null
}

export type AllocationDraft = {
  revision: string
  moves: AllocationMove[]
  unresolved_households: number
  mean_km_delta: number | null
}

export type { SolverDiagnostics, SolverStage }
export type PreviewWithDiagnostics = EvacuationPreview

const e = encodeURIComponent

// Same-origin POST paths for the operator allocation endpoints. Paths begin at
// /disasters; the /api prefix belongs to the transport, which also maps demo
// mode. Callers pass these to `live.request` alongside a typed body.

export const allocationDraftPath = (disasterId: string) =>
  `/disasters/${e(disasterId)}/allocation/draft`
export const allocationPublishPath = (disasterId: string) =>
  `/disasters/${e(disasterId)}/allocation/publish`

const STATUS_LABEL: Record<string, string> = {
  OPTIMAL: 'Proven optimal',
  FEASIBLE: 'Feasible, not proven optimal',
  TIME_LIMIT: 'Timed out — best feasible plan',
  TIMEOUT: 'Timed out — best feasible plan',
  INFEASIBLE: 'No feasible assignment',
  NO_DESTINATION: 'No destination available',
  EMPTY: 'No households to place',
}

/** Human wording for solver statuses; unknown values pass through untouched. */
export function solverStatusLabel(status: string): string {
  const key = status.trim().toUpperCase()
  return STATUS_LABEL[key] ?? status
}

export function solverStatusTone(status: string): string {
  switch (status.trim().toUpperCase()) {
    case 'OPTIMAL':
      return 't-green'
    case 'FEASIBLE':
    case 'TIME_LIMIT':
    case 'TIMEOUT':
      return 't-amber'
    case 'INFEASIBLE':
    case 'NO_DESTINATION':
      return 't-red'
    default:
      return 't-muted'
  }
}

/** Only offer value/bound columns when the solver actually reported them. */
export function diagnosticsColumns(stages: SolverStage[]) {
  return {
    value: stages.some((stage) => stage.value != null),
    bound: stages.some((stage) => stage.bound != null),
  }
}

export function formatSeconds(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return 'Not reported'
  if (seconds < 1) return `${Math.round(seconds * 1000)} ms`
  return `${seconds.toFixed(2)} s`
}

/** Signed mean travel change; travel is a trade-off, so no verdict is implied. */
export function kmDelta(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return 'Not reported'
  if (Math.abs(value) < 0.05) return 'No change'
  return `${value > 0 ? '+' : '−'}${Math.abs(value).toFixed(1)} km`
}

export const moveCount = (moves: AllocationMove[]) => moves.length

/** Backend conflict code for a draft whose revisions/inputs are out of date. */
export const STALE_DRAFT_CODE = 'allocation_draft_stale'

/**
 * Only the stale-draft conflict invalidates a draft. Other 409 conflicts (for
 * example an operation that is no longer active) must be reported as-is.
 */
export function isStaleDraftConflict(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  return (error as { code?: unknown }).code === STALE_DRAFT_CODE
}

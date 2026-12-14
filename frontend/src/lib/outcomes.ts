// Additive evacuation metrics from the integrated backend. The generated schema
// still types `placement_outcomes` and `resource_deficits` as empty maps, so the
// dashboard reads them through this local shape. The rules are deliberately
// narrow:
//
// - `unmet_households` counts households whose assigned shelter lacks a listed
//   need (a per-household compatibility mismatch). It is not a measure of every
//   need being met and does not include aggregate resource shortages.
// - `placement_outcomes` classifies each household exactly once as confirmed,
//   provisional or requires_intervention. A key the backend omits is zero
//   within a reported map; an absent map is unknown, never "all confirmed".
// - `resource_deficits` counts units by which known demand exceeds a quantified
//   shelter count. Missing resource keys are zero within a reported map. These
//   units are not households and must not be added to outcome counts.
import type { EvacuationMetrics, PlacementStatus } from '../api/types'

export type PlacementOutcomes = Partial<Record<PlacementStatus, number>>
export type ResourceDeficits = Record<string, number | null | undefined>

type MetricsWithOutcomes = EvacuationMetrics & {
  placement_outcomes?: PlacementOutcomes | null
  resource_deficits?: ResourceDeficits | null
}

/** Narrow wording for `unmet_households`; never "every need met". */
export const COMPATIBILITY_MISMATCH_LABEL = 'Household compatibility mismatches'

export const RESOURCE_DEFICIT_LABEL: Record<string, string> = {
  accessible_spaces: 'Accessible spaces',
  powered_spaces: 'Powered spaces',
  refrigerated_spaces: 'Refrigerated spaces',
  pet_spaces: 'Pet spaces',
}

const RESOURCE_ORDER = ['accessible_spaces', 'powered_spaces', 'refrigerated_spaces', 'pet_spaces']

const isMap = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const units = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null

export type PlacementTally = {
  reported: boolean
  confirmed: number | null
  provisional: number | null
  requiresIntervention: number | null
  /** Confirmed + provisional + requires intervention, when reported. */
  total: number | null
}

/**
 * Household placement statuses. Missing status keys are zero inside a reported
 * map, so an all-confirmed plan can arrive as `{confirmed: n}`. An absent map
 * means the server did not report outcomes and every figure stays unknown.
 */
export function placementTally(metrics: EvacuationMetrics): PlacementTally {
  const outcomes = (metrics as MetricsWithOutcomes).placement_outcomes
  if (!isMap(outcomes)) {
    return { reported: false, confirmed: null, provisional: null, requiresIntervention: null, total: null }
  }
  const confirmed = units(outcomes.confirmed) ?? 0
  const provisional = units(outcomes.provisional) ?? 0
  const requiresIntervention = units(outcomes.requires_intervention) ?? 0
  return {
    reported: true,
    confirmed,
    provisional,
    requiresIntervention,
    total: confirmed + provisional + requiresIntervention,
  }
}

export type DeficitRow = { resource: string; label: string; units: number }
export type DeficitSummary = { reported: boolean; rows: DeficitRow[] }

/**
 * Known resource deficits as units, not households. Only non-zero entries are
 * returned; a reported map with none means "none reported", while an absent map
 * stays unknown.
 */
export function resourceDeficitRows(metrics: EvacuationMetrics): DeficitSummary {
  const deficits = (metrics as MetricsWithOutcomes).resource_deficits
  if (!isMap(deficits)) return { reported: false, rows: [] }
  const keys = [...RESOURCE_ORDER, ...Object.keys(deficits).filter((key) => !RESOURCE_ORDER.includes(key))]
  const rows: DeficitRow[] = []
  for (const resource of keys) {
    const count = units(deficits[resource]) ?? 0
    if (count <= 0) continue
    rows.push({
      resource,
      label: RESOURCE_DEFICIT_LABEL[resource] ?? resource.replace(/_/g, ' '),
      units: count,
    })
  }
  return { reported: true, rows }
}

/** Compact, human-readable deficit list. Unknown is stated, never zeroed. */
export function formatDeficits(summary: DeficitSummary): string {
  if (!summary.reported) return 'Not reported'
  if (!summary.rows.length) return 'None reported'
  return summary.rows.map((row) => `${row.label} ${row.units.toLocaleString()}`).join(', ')
}

function outcomePhrase(tally: PlacementTally): string {
  if (!tally.reported) return 'placement outcomes were not reported'
  const total = (tally.total ?? 0).toLocaleString()
  const confirmed = (tally.confirmed ?? 0).toLocaleString()
  const provisional = (tally.provisional ?? 0).toLocaleString()
  const intervention = (tally.requiresIntervention ?? 0).toLocaleString()
  if ((tally.requiresIntervention ?? 0) > 0) {
    return `${confirmed} confirmed, ${provisional} provisional and ${intervention} requiring intervention of ${total} placements`
  }
  if ((tally.provisional ?? 0) > 0) {
    return `${confirmed} confirmed and ${provisional} provisional of ${total} placements`
  }
  return `all ${total} placements confirmed`
}

function deficitPhrase(summary: DeficitSummary): string {
  if (!summary.reported) return 'resource deficits were not reported'
  if (!summary.rows.length) return 'no quantified resource deficits'
  const rows = summary.rows.map((row) => `${row.label.toLowerCase()} ${row.units.toLocaleString()}`)
  return `quantified resource deficits remain (${rows.join(', ')})`
}

/**
 * One honest sentence comparing the two plans. It reports compatibility
 * mismatches, the Haven placement outcomes and any quantified deficits, so a
 * zero mismatch count is never presented as every need being met.
 */
export function comparisonHeadline(nearest: EvacuationMetrics, haven: EvacuationMetrics): string {
  const n = nearest.unmet_households
  const p = haven.unmet_households
  const mismatches =
    p === 0 && n > 0
      ? `Haven has no household compatibility mismatches, against ${n.toLocaleString()} with nearest-shelter routing`
      : p === 0
        ? 'Neither plan has a household compatibility mismatch'
        : p < n
          ? `Haven reduces household compatibility mismatches from ${n.toLocaleString()} to ${p.toLocaleString()}`
          : p === n
            ? `Both plans have ${p.toLocaleString()} household compatibility mismatches`
            : `Haven has ${p.toLocaleString()} household compatibility mismatches, against ${n.toLocaleString()} with nearest-shelter routing`
  return `${mismatches}; ${outcomePhrase(placementTally(haven))}; ${deficitPhrase(resourceDeficitRows(haven))}.`
}

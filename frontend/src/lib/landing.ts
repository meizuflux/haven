// Presentation helpers for the public landing page. The landing reads the immutable seeded preview
// from the API; nothing here invents figures. These helpers keep the copy and the comparison rows in
// one place so they can be tested without rendering React.
import type { EvacuationMetrics, EvacuationPreview } from '../api/types'
import { formatDeficits, placementTally, resourceDeficitRows } from './outcomes'

// The landing deliberately bypasses the session-aware client. These public routes are same-origin,
// read-only and independent of the operator/resident session, so the landing keeps working before
// an optional demo session exists.
export const DISASTERS_PATH = '/api/demo/disasters'

export function evacuationPreviewPath(disasterId: string): string {
  return `${DISASTERS_PATH}/${encodeURIComponent(disasterId)}/evacuation/preview`
}

type DisasterSummary = { id: string; name: string; affected_area: string }
type PreviewResponse = Pick<Response, 'ok' | 'status' | 'json'>
type FetchPreview = (path: string, init: { signal?: AbortSignal }) => Promise<PreviewResponse>

export type SeededPreview = {
  preview: EvacuationPreview
  scenario: string
  area: string
}

export async function loadSeededPreview(fetcher: FetchPreview, signal?: AbortSignal): Promise<SeededPreview> {
  const listResponse = await fetcher(DISASTERS_PATH, { signal })
  if (!listResponse.ok) throw new Error(`Seeded disasters request failed: ${listResponse.status}`)
  const list = (await listResponse.json()) as { disasters?: DisasterSummary[] }
  const disaster = list.disasters?.[0]
  if (!disaster) throw new Error('No seeded scenario')

  const previewResponse = await fetcher(evacuationPreviewPath(disaster.id), { signal })
  if (!previewResponse.ok) throw new Error(`Seeded preview request failed: ${previewResponse.status}`)
  const preview = (await previewResponse.json()) as EvacuationPreview
  return { preview, scenario: disaster.name, area: disaster.affected_area }
}

export type LandingSummary = {
  households: number
  people: number
  shelters: number
  unmetNearest: number
  unmetHaven: number
  overCapacityNearest: number
  overCapacityHaven: number
  /** Null when the preview did not report placement outcomes. */
  requiresInterventionNearest: number | null
  requiresInterventionHaven: number | null
  /** Quantified resource units, or "Not reported" / "None reported". */
  deficitsHaven: string
  meanNearestKm: number | null
  meanHavenKm: number | null
  travelDeltaKm: number | null
}

export function summarizePreview(preview: EvacuationPreview): LandingSummary {
  const nearestOutcomes = placementTally(preview.naive)
  const havenOutcomes = placementTally(preview.personalized)
  return {
    households: preview.personalized.households,
    people: preview.personalized.people,
    shelters: preview.personalized.shelters.length,
    unmetNearest: preview.naive.unmet_households,
    unmetHaven: preview.personalized.unmet_households,
    overCapacityNearest: preview.naive.people_over_capacity,
    overCapacityHaven: preview.personalized.people_over_capacity,
    requiresInterventionNearest: nearestOutcomes.reported ? nearestOutcomes.requiresIntervention : null,
    requiresInterventionHaven: havenOutcomes.reported ? havenOutcomes.requiresIntervention : null,
    deficitsHaven: formatDeficits(resourceDeficitRows(preview.personalized)),
    meanNearestKm: preview.naive.travel.mean_km,
    meanHavenKm: preview.personalized.travel.mean_km,
    travelDeltaKm: travelDelta(preview.naive, preview.personalized),
  }
}

export function travelDelta(nearest: EvacuationMetrics, haven: EvacuationMetrics): number | null {
  const from = nearest.travel.mean_km
  const to = haven.travel.mean_km
  if (from == null || to == null) return null
  return to - from
}

export function formatKm(value: number | null | undefined): string {
  return value == null ? '—' : `${value.toFixed(1)} km`
}

export function formatDelta(delta: number | null): string {
  if (delta == null) return '—'
  if (Math.abs(delta) < 0.05) return 'same'
  return `${delta > 0 ? '+' : '−'}${Math.abs(delta).toFixed(1)} km`
}

export type TradeoffInput = {
  nearestKm: number | null
  havenKm: number | null
  nearestUnmet: number
  havenUnmet: number
  nearestOverCapacity: number
  havenOverCapacity: number
  /** Optional outcome counts; null or omitted means the preview did not report them. */
  requiresInterventionNearest?: number | null
  requiresInterventionHaven?: number | null
}

function needsPhrase(input: TradeoffInput): string {
  const changes: string[] = []
  const { nearestUnmet, havenUnmet, nearestOverCapacity, havenOverCapacity } = input
  if (havenUnmet !== nearestUnmet) {
    changes.push(
      `household compatibility mismatches ${havenUnmet < nearestUnmet ? 'fall' : 'rise'} from ${nearestUnmet} to ${havenUnmet} households`,
    )
  }
  const nearestIntervention = input.requiresInterventionNearest
  const havenIntervention = input.requiresInterventionHaven
  if (nearestIntervention != null && havenIntervention != null) {
    if (havenIntervention > nearestIntervention) {
      changes.push(`placements requiring intervention rise from ${nearestIntervention} to ${havenIntervention}`)
    } else if (havenIntervention < nearestIntervention) {
      changes.push(`placements requiring intervention fall from ${nearestIntervention} to ${havenIntervention}`)
    } else if (havenIntervention > 0) {
      changes.push(`${havenIntervention} placements still require intervention`)
    }
  }
  if (havenOverCapacity !== nearestOverCapacity) {
    changes.push(
      `capacity overflow ${havenOverCapacity < nearestOverCapacity ? 'falls' : 'rises'} from ${nearestOverCapacity} to ${havenOverCapacity} people`,
    )
  }
  if (changes.length === 0) return 'household compatibility mismatches and capacity overflow are unchanged'
  if (changes.length === 1) return changes[0]
  return `${changes.slice(0, -1).join(', ')} and ${changes[changes.length - 1]}`
}

/**
 * One sentence that states the observed trade-off in the seeded comparison. It only reports counts
 * that the preview actually returns, so equal or worse outcomes are never presented as an
 * improvement. Travel is a simulated straight-line estimate, not a driven route.
 */
export function travelTradeoff(input: TradeoffInput): string {
  const { nearestKm, havenKm } = input
  if (nearestKm == null || havenKm == null) return 'Travel comparison unavailable for this scenario.'
  const delta = havenKm - nearestKm
  const needs = needsPhrase(input)
  if (Math.abs(delta) < 0.05) return `Simulated straight-line travel is about the same; ${needs}.`
  const amount = `${Math.abs(delta).toFixed(1)} km`
  return delta > 0
    ? `Haven adds ${amount} of simulated straight-line travel; ${needs}.`
    : `Haven shortens simulated straight-line travel by ${amount}; ${needs}.`
}

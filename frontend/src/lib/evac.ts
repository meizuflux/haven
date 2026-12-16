import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../api'
import type { EvacuationMetrics, EvacuationPreview, Requirement } from '../api/types'
import { errorMessage } from './ops'

export type Algo = 'naive' | 'personalized'

// Canonical supports, in the backend contract's display order. Older spellings
// are folded into these by `canonicalRequirement`, so a preview that still
// reports `step_free_access`, `equipment_power` or `refrigeration` maps onto the
// canonical support instead of being dropped.
export const REQUIREMENTS: Requirement[] = [
  'medication',
  'medical_staff',
  'wheelchair_accessible',
  'pets',
  'child_friendly',
  'special_care',
  'accessible_spaces',
  'powered_spaces',
  'refrigerated_spaces',
  'pet_spaces',
]

export const REQ_LABEL: Record<Requirement, string> = {
  medication: 'Medication',
  medical_staff: 'Medical staff',
  wheelchair_accessible: 'Step-free / wheelchair access',
  pets: 'Pets',
  child_friendly: 'Child-friendly',
  special_care: 'Special care',
  accessible_spaces: 'Accessible spaces',
  powered_spaces: 'Powered spaces',
  refrigerated_spaces: 'Refrigerated spaces',
  pet_spaces: 'Pet spaces',
}
export const REQ_UNMET_LABEL: Record<Requirement, string> = {
  medication: 'Medication not available',
  medical_staff: 'No medical staff',
  wheelchair_accessible: 'No step-free access',
  pets: 'Pets not allowed',
  child_friendly: 'Not child-friendly',
  special_care: 'No special care',
  accessible_spaces: 'No accessible spaces',
  powered_spaces: 'No powered spaces',
  refrigerated_spaces: 'No refrigerated spaces',
  pet_spaces: 'No pet spaces',
}

const REQ_ALIAS: Record<string, Requirement> = {
  step_free_access: 'wheelchair_accessible',
  wheelchair: 'wheelchair_accessible',
  equipment_power: 'powered_spaces',
  refrigeration: 'refrigerated_spaces',
}

/** Fold alias spellings onto the canonical support name. */
export function canonicalRequirement(requirement: Requirement | string): Requirement {
  return REQ_ALIAS[requirement] ?? (requirement as Requirement)
}

const readable = (requirement: string) => requirement.replace(/_/g, ' ')

/** Display label for any requirement spelling, including unknown future ones. */
export function requirementLabel(requirement: Requirement | string): string {
  return REQ_LABEL[canonicalRequirement(requirement)] ?? readable(requirement)
}

export function unmetLabel(requirement: Requirement | string): string {
  return REQ_UNMET_LABEL[canonicalRequirement(requirement)] ?? `No ${readable(requirement)}`
}

export function hasUnmet(household: { unmet: Requirement[] }, filter: Requirement | 'any' | null): boolean {
  if (filter == null) return true
  if (filter === 'any') return household.unmet.length > 0
  return household.unmet.some((need) => canonicalRequirement(need) === filter)
}

export type NeedTotal = { households: number; unmet_households: number }

/**
 * Need counts with aliases folded together. When a preview reports both a
 * canonical name and an alias (for example `wheelchair_accessible` and
 * `step_free_access`), the canonical entry wins rather than double counting the
 * same households.
 */
export function needTotals(metrics: EvacuationMetrics): Map<Requirement, NeedTotal> {
  const totals = new Map<Requirement, NeedTotal>()
  const aliased: { key: Requirement; total: NeedTotal }[] = []
  for (const need of metrics.needs) {
    const key = canonicalRequirement(need.requirement)
    const total = { households: need.households, unmet_households: need.unmet_households }
    if (key !== need.requirement) {
      aliased.push({ key, total })
    } else {
      totals.set(key, total)
    }
  }
  for (const { key, total } of aliased) {
    if (!totals.has(key)) totals.set(key, total)
  }
  return totals
}

export const compact = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))
export const pct = (v: number | null) => (v == null ? '—' : `${Math.round(v * 100)}%`)
export const km = (v: number | null) => (v == null ? '—' : `${v.toFixed(1)} km`)

// Fetches the operator-only evacuation preview; refetches when the disaster changes or reload() runs.
export function useEvacuationPreview(disasterId: string | null, enabled = true) {
  const [preview, setPreview] = useState<EvacuationPreview | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const seq = useRef(0)
  const disasterRef = useRef(disasterId)
  disasterRef.current = disasterId
  const enabledRef = useRef(enabled)
  enabledRef.current = enabled

  const reload = useCallback(async () => {
    // A callback from an earlier disaster/disabled render must never fetch or
    // apply a response for the newly selected disaster.
    if (!disasterId || disasterRef.current !== disasterId || !enabledRef.current) return
    const mine = ++seq.current
    setLoading(true)
    setError(null)
    try {
      const p = await api.getEvacuationPreview(disasterId)
      if (seq.current === mine && disasterRef.current === disasterId) setPreview(p)
    } catch (e) {
      if (seq.current === mine && disasterRef.current === disasterId) setError(errorMessage(e))
    } finally {
      if (seq.current === mine && disasterRef.current === disasterId) setLoading(false)
    }
  }, [disasterId])

  useEffect(() => {
    seq.current += 1
    setPreview(null)
    setError(null)
    if (!enabled || !disasterId) {
      setLoading(false)
      return
    }
    setLoading(false)
    void reload()
    return () => { seq.current += 1 }
  }, [disasterId, enabled, reload])

  return { preview, loading, error, reload }
}

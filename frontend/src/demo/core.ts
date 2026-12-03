import type {
  ActivityEntry,
  Family,
  FamilyPatch,
  HurricaneStatus,
  Plan,
  Report,
  Shelter,
  ShelterInput,
  ShelterPatch,
  Update,
  UpdateInput,
} from '../api/types'
import { DEMO_OVERLAY_VERSION, type DemoOverlay, type DemoReport } from './types'

export function emptyOverlay(): DemoOverlay {
  return { version: DEMO_OVERLAY_VERSION }
}

function mergeById<T extends { id: string; disaster_id?: string }>(
  items: T[],
  overrides: Record<string, T> | undefined,
  disasterId?: string,
): T[] {
  if (!overrides) return items
  const matchesDisaster = (item: T) => !disasterId || !item.disaster_id || item.disaster_id === disasterId
  const known = new Set(items.map((item) => item.id))
  const next = items.map((item) => {
    const override = overrides[item.id]
    return override && matchesDisaster(override) ? override : item
  })
  for (const [id, item] of Object.entries(overrides)) {
    if (!known.has(id) && matchesDisaster(item)) next.push(item)
  }
  return next
}

export function isDemoOverlay(value: unknown): value is DemoOverlay {
  if (!value || typeof value !== 'object') return false
  return (value as Partial<DemoOverlay>).version === DEMO_OVERLAY_VERSION
}

export function cloneOverlay(overlay: DemoOverlay): DemoOverlay {
  return structuredClone(overlay)
}

export function applyFamilies(
  base: Family[] | undefined,
  overlay: DemoOverlay,
  disasterId?: string,
): Family[] | undefined {
  if (!base || !overlay.families) return base
  return base.map((family) => {
    const override = overlay.families?.[family.id]
    return override && (!disasterId || override.disaster_id === disasterId) ? override : family
  })
}

export function applyShelters(
  base: Shelter[] | undefined,
  overlay: DemoOverlay,
  disasterId?: string,
): Shelter[] | undefined {
  return base ? mergeById(base, overlay.shelters, disasterId) : base
}

export function applyPlans(
  base: Plan[] | undefined,
  overlay: DemoOverlay,
  disasterId?: string,
): Plan[] | undefined {
  if (!base) return base
  return base.map((plan) => {
    const override = overlay.plans?.[plan.family_id]
    return override && (!disasterId || override.disaster_id === disasterId) ? override : plan
  })
}

export function applyUpdates(base: Update[], overlay: DemoOverlay, disasterId?: string): Update[] {
  const local = (overlay.updates ?? []).filter((update) => !disasterId || update.disaster_id === disasterId)
  const ids = new Set(base.map((update) => update.id))
  return [...local.filter((update) => !ids.has(update.id)), ...base]
}

export function applyReports(base: Report[], overlay: DemoOverlay, disasterId?: string): Report[] {
  return mergeById<DemoReport>(base, overlay.reports, disasterId)
}

export function applyActivity(
  base: ActivityEntry[],
  overlay: DemoOverlay,
  disasterId?: string,
): ActivityEntry[] {
  const local = (overlay.activity ?? []).filter((entry) => !disasterId || entry.disaster_id === disasterId)
  return [...local, ...base]
}

const now = () => new Date().toISOString()
const unique = (prefix: string, at: string) => `${prefix}_${at.replace(/\D/g, '')}_${Math.random().toString(36).slice(2, 8)}`

function activity(disasterId: string, type: string, summary: string, ref: ActivityEntry['ref'], at: string): ActivityEntry {
  return {
    id: unique('activity_demo', at),
    disaster_id: disasterId,
    type,
    summary,
    ref,
    actor: { id: 'demo-operator', kind: 'operator', name: 'Demo operator' },
    created_at: at,
  }
}

export function initiateEvacuation(
  overlay: DemoOverlay,
  input: { disasterId: string; affectedArea: string; householdCount: number; name: string; category: number },
): { overlay: DemoOverlay; hurricane: HurricaneStatus } {
  const at = now()
  const update: Update = {
    id: unique('update_demo', at),
    disaster_id: input.disasterId,
    title: `${input.name} evacuation order`,
    message:
      `Category ${input.category} hurricane. Mandatory evacuation for ${input.affectedArea}. ` +
      'Open Haven for your personalized shelter assignment and follow instructions from local officials.',
    severity: 'critical',
    published_at: at,
    target: { type: 'all' },
  }
  const next = cloneOverlay(overlay)
  next.updates = [update, ...(overlay.updates ?? [])]
  next.activity = [
    activity(input.disasterId, 'update_published', `Broadcast sent to all families: ${update.title}`, { kind: 'update', id: update.id }, at),
    activity(
      input.disasterId,
      'hurricane_initiated',
      `${input.name} (Category ${input.category}) initiated: personalized assignments published to ${input.householdCount} households`,
      { kind: 'disaster', id: input.disasterId },
      at,
    ),
    ...(overlay.activity ?? []),
  ]
  const hurricane: HurricaneStatus = {
    disaster_id: input.disasterId,
    phase: 'active',
    hurricane: { name: input.name, category: input.category },
    started_at: at,
    updated_at: at,
  }
  next.hurricane = hurricane
  next.hurricane_update_id = update.id
  return { overlay: next, hurricane }
}

export function resetEvacuation(overlay: DemoOverlay): DemoOverlay {
  const next = cloneOverlay(overlay)
  const updateId = overlay.hurricane_update_id
  if (updateId) {
    next.updates = (overlay.updates ?? []).filter((update) => update.id !== updateId)
    next.activity = (overlay.activity ?? []).filter(
      (entry) => !(entry.ref.kind === 'update' && entry.ref.id === updateId) && entry.type !== 'hurricane_initiated',
    )
  }
  next.hurricane = undefined
  next.hurricane_update_id = null
  return next
}

export function publishUpdate(
  overlay: DemoOverlay,
  input: UpdateInput & { disaster_id: string },
  shelterName?: string,
): { overlay: DemoOverlay; update: Update } {
  const at = now()
  const target = input.target ?? { type: 'all' }
  const update: Update = {
    id: unique('update_demo', at),
    disaster_id: input.disaster_id,
    title: input.title,
    message: input.message,
    severity: input.severity,
    published_at: at,
    target,
  }
  const audience =
    target.type === 'shelter'
      ? `families assigned to ${shelterName || target.shelter_id}`
      : 'all families'
  const next = cloneOverlay(overlay)
  next.updates = [update, ...(overlay.updates ?? [])]
  next.activity = [
    activity(input.disaster_id, 'update_published', `Broadcast sent to ${audience}: ${update.title}`, { kind: 'update', id: update.id }, at),
    ...(overlay.activity ?? []),
  ]
  return { overlay: next, update }
}

export function recipientCount(familyCount: number, plans: Plan[], target: UpdateInput['target']): number {
  if (!target || target.type !== 'shelter') return familyCount
  const ids = new Set(plans.filter((plan) => plan.shelter?.id === target.shelter_id).map((plan) => plan.family_id))
  return ids.size
}

export function patchFamily(overlay: DemoOverlay, current: Family, id: string, patch: FamilyPatch): Family {
  const nextFamily: Family = {
    ...current,
    ...patch,
    needs: { ...current.needs, ...(patch.needs ?? {}) },
    resources: { ...current.resources, ...(patch.resources ?? {}) },
    location: { ...current.location, ...(patch.location ?? {}) },
    updated_at: now(),
  }
  overlay.families = { ...(overlay.families ?? {}), [id]: nextFamily }
  return nextFamily
}

export function patchShelter(overlay: DemoOverlay, current: Shelter, id: string, patch: ShelterPatch): Shelter {
  const nextShelter: Shelter = {
    ...current,
    ...patch,
    capacity: {
      total_people: patch.capacity?.total_people ?? current.capacity.total_people,
      available_people: patch.capacity?.available_people ?? current.capacity.available_people,
    },
    capabilities: {
      child_friendly: patch.capabilities?.child_friendly ?? current.capabilities.child_friendly,
      medical_staff: patch.capabilities?.medical_staff ?? current.capabilities.medical_staff,
      pets_allowed: patch.capabilities?.pets_allowed ?? current.capabilities.pets_allowed,
      special_care_notes: patch.capabilities?.special_care_notes ?? current.capabilities.special_care_notes,
      wheelchair_accessible: patch.capabilities?.wheelchair_accessible ?? current.capabilities.wheelchair_accessible,
    },
    resources: {
      clothes: patch.resources?.clothes ?? current.resources.clothes,
      food: patch.resources?.food ?? current.resources.food,
      medication: patch.resources?.medication ?? current.resources.medication,
      water: patch.resources?.water ?? current.resources.water,
    },
    location: { ...current.location, ...(patch.location ?? {}) },
    updated_at: now(),
  }
  overlay.shelters = { ...(overlay.shelters ?? {}), [id]: nextShelter }
  return nextShelter
}

export function createShelter(overlay: DemoOverlay, input: ShelterInput): Shelter {
  const at = now()
  const shelter: Shelter = {
    id: unique('shelter_demo', at),
    disaster_id: input.disaster_id,
    name: input.name,
    address: input.address,
    location: input.location,
    status: input.status,
    capacity: {
      total_people: input.capacity?.total_people ?? 0,
      available_people: input.capacity?.available_people ?? 0,
    },
    capabilities: {
      child_friendly: input.capabilities?.child_friendly ?? false,
      medical_staff: input.capabilities?.medical_staff ?? [],
      pets_allowed: input.capabilities?.pets_allowed ?? false,
      special_care_notes: input.capabilities?.special_care_notes ?? null,
      wheelchair_accessible: input.capabilities?.wheelchair_accessible ?? false,
    },
    resources: {
      clothes: input.resources?.clothes ?? 'unknown',
      food: input.resources?.food ?? 'unknown',
      medication: input.resources?.medication ?? 'unknown',
      water: input.resources?.water ?? 'unknown',
    },
    updated_at: at,
  }
  overlay.shelters = { ...(overlay.shelters ?? {}), [shelter.id]: shelter }
  return shelter
}

export function regeneratePlan(overlay: DemoOverlay, existing: Plan): Plan {
  const plan: Plan = { ...existing, version: existing.version + 1, updated_at: now() }
  overlay.plans = { ...(overlay.plans ?? {}), [plan.family_id]: plan }
  return plan
}

export function patchReport(overlay: DemoOverlay, current: DemoReport, status: Report['status']): DemoReport {
  const report: DemoReport = { ...current, status }
  overlay.reports = { ...(overlay.reports ?? {}), [report.id]: report }
  return report
}

export function addReport(overlay: DemoOverlay, report: DemoReport): DemoReport {
  overlay.reports = { ...(overlay.reports ?? {}), [report.id]: report }
  return report
}

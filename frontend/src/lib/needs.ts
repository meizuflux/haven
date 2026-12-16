import type { Family } from '../api/types'

// Structured household needs arrive with issue #02. They are additive to the
// generated schema, so the dashboard models them locally until the API types
// are regenerated. `null` always means "not recorded", never "none".
export type Mobility = 'independent' | 'assisted' | 'wheelchair'

export type FamilyNeeds = Family['needs'] & {
  mobility?: Mobility | null
  step_free_access?: boolean | null
  equipment_power?: boolean | null
  refrigeration?: boolean | null
  pickup_required?: boolean | null
  pet_count?: number | null
}

export type FamilyWithNeeds = Omit<Family, 'needs'> & { needs: FamilyNeeds }

export const needsOf = (family: Family): FamilyNeeds => family.needs as FamilyNeeds

export const MOBILITY_OPTIONS: { value: Mobility | ''; label: string }[] = [
  { value: '', label: 'Unknown' },
  { value: 'independent', label: 'Independent' },
  { value: 'assisted', label: 'Needs assistance' },
  { value: 'wheelchair', label: 'Wheelchair user' },
]

const MOBILITY_LABEL: Record<Mobility, string> = {
  independent: 'Independent',
  assisted: 'Needs assistance',
  wheelchair: 'Wheelchair user',
}

export function mobilityLabel(value: Mobility | null | undefined): string {
  return value ? MOBILITY_LABEL[value] ?? value : 'Unknown'
}

/** Tri-state boolean copy: unknown, no and required stay visibly distinct. */
export function triStateLabel(value: boolean | null | undefined, yes = 'Required', no = 'Not needed'): string {
  return value == null ? 'Unknown' : value ? yes : no
}

export function petCountLabel(value: number | null | undefined): string {
  if (value == null) return 'Unknown'
  if (value === 0) return 'None'
  return `${value.toLocaleString()} ${value === 1 ? 'animal' : 'animals'}`
}

export type NeedTag = { key: string; label: string; tone: string }

// Compact tags for the household list. They describe planning inputs only; a
// note that merely mentions a need does not create one.
export function planningNeedTags(family: Family): NeedTag[] {
  const n = needsOf(family)
  const tags: NeedTag[] = []
  if (n.immediate_medication) tags.push({ key: 'medication', label: 'Medication', tone: 't-red' })
  if (n.refrigeration) tags.push({ key: 'refrigeration', label: 'Refrigerated storage', tone: 't-amber' })
  if (n.step_free_access) tags.push({ key: 'step-free', label: 'Step-free access', tone: 't-amber' })
  if (n.mobility === 'wheelchair') tags.push({ key: 'mobility', label: 'Wheelchair user', tone: 't-amber' })
  else if (n.mobility === 'assisted') tags.push({ key: 'mobility', label: 'Needs assistance', tone: 't-amber' })
  if (n.equipment_power) tags.push({ key: 'power', label: 'Equipment power', tone: 't-amber' })
  if (n.pet_count != null) {
    if (n.pet_count > 0) {
      tags.push({ key: 'pets', label: `${n.pet_count} ${n.pet_count === 1 ? 'animal' : 'animals'}`, tone: 't-muted' })
    }
  } else if (n.pets) {
    tags.push({ key: 'pets', label: 'Pets', tone: 't-muted' })
  }
  if (n.pickup_required) tags.push({ key: 'pickup', label: 'Pickup needed', tone: 't-amber' })
  if (!family.resources.has_car) tags.push({ key: 'no-car', label: 'No car', tone: 't-amber' })
  return tags
}

export const hasPlanningNeeds = (family: Family) => planningNeedTags(family).length > 0

/**
 * Keep the pet count and pets flag coherent when the checkbox is toggled.
 * Re-checking after an unchecked box (which recorded zero animals) returns the
 * count to unknown instead of claiming the household still has none.
 */
export function petsPatch(needs: FamilyNeeds, checked: boolean): Partial<FamilyNeeds> {
  if (!checked) return { pets: false, pet_count: 0 }
  return needs.pet_count === 0 ? { pets: true, pet_count: null } : { pets: true }
}

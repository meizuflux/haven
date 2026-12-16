import assert from 'node:assert/strict'
import test from 'node:test'
import type { Family } from '../src/api/types'
import {
  hasPlanningNeeds,
  mobilityLabel,
  needsOf,
  petCountLabel,
  petsPatch,
  planningNeedTags,
  triStateLabel,
  type FamilyNeeds,
} from '../src/lib/needs'
import { reportActions, reportLink } from '../src/lib/ops'

function family(needs: FamilyNeeds = {} as FamilyNeeds, hasCar = true): Family {
  return {
    id: 'family_0001',
    disaster_id: 'golden_gate_hurricane',
    adults: 2,
    children: 1,
    location: { latitude: 26.2, longitude: -81.7 },
    resources: { has_car: hasCar },
    needs,
    updated_at: '2026-12-02T00:00:00Z',
  } as unknown as Family
}

test('unknown, none and required remain distinct for structured needs', () => {
  assert.equal(mobilityLabel(undefined), 'Unknown')
  assert.equal(mobilityLabel(null), 'Unknown')
  assert.equal(mobilityLabel('independent'), 'Independent')
  assert.equal(mobilityLabel('assisted'), 'Needs assistance')
  assert.equal(mobilityLabel('wheelchair'), 'Wheelchair user')

  assert.equal(triStateLabel(undefined), 'Unknown')
  assert.equal(triStateLabel(null), 'Unknown')
  assert.equal(triStateLabel(false, 'Pickup needed'), 'Not needed')
  assert.equal(triStateLabel(true, 'Pickup needed'), 'Pickup needed')

  assert.equal(petCountLabel(null), 'Unknown')
  assert.equal(petCountLabel(0), 'None')
  assert.equal(petCountLabel(1), '1 animal')
  assert.equal(petCountLabel(3), '3 animals')
})

test('planning tags follow explicit fields, never prose notes', () => {
  const notedOnly = family({
    medical_notes: 'Limited mobility after surgery; needs help reaching a vehicle.',
  } as FamilyNeeds)
  assert.deepEqual(planningNeedTags(notedOnly), [])
  assert.equal(hasPlanningNeeds(notedOnly), false)

  const structured = family({
    mobility: 'wheelchair',
    step_free_access: true,
    equipment_power: true,
    refrigeration: false,
    pickup_required: true,
    pet_count: 2,
    immediate_medication: true,
    medical_notes: null,
    accessibility_notes: null,
    other_special_care: null,
    pets: true,
  } as FamilyNeeds, false)
  const keys = planningNeedTags(structured).map((tag) => tag.label)
  assert.deepEqual(keys, [
    'Medication',
    'Step-free access',
    'Wheelchair user',
    'Equipment power',
    '2 animals',
    'Pickup needed',
    'No car',
  ])
  assert.equal(needsOf(structured).pet_count, 2)
})

test('a known pet count replaces the generic pets tag', () => {
  const tags = planningNeedTags(family({ pets: true, pet_count: 0 } as FamilyNeeds))
  assert.deepEqual(tags, [])
  const counted = planningNeedTags(family({ pets: true, pet_count: 4 } as FamilyNeeds))
  assert.deepEqual(counted.map((tag) => tag.label), ['4 animals'])
})

test('re-checking pets after unchecking does not leave a known zero count', () => {
  const unchecked = petsPatch({ pets: true, pet_count: 3 } as FamilyNeeds, false)
  assert.deepEqual(unchecked, { pets: false, pet_count: 0 })
  const rechecked = petsPatch({ ...({} as FamilyNeeds), ...unchecked } as FamilyNeeds, true)
  assert.deepEqual(rechecked, { pets: true, pet_count: null })
  const known = petsPatch({ pets: true, pet_count: 4 } as FamilyNeeds, true)
  assert.deepEqual(known, { pets: true })
})

test('report links and actions make acknowledgement explicit', () => {
  assert.equal(reportLink('report 1'), '/comms/reports?report=report%201')
  assert.deepEqual(reportActions('received'), { acknowledge: true, resolve: true, reopen: false })
  assert.deepEqual(reportActions('acknowledged'), { acknowledge: false, resolve: true, reopen: false })
  assert.deepEqual(reportActions('resolved'), { acknowledge: false, resolve: false, reopen: true })
})

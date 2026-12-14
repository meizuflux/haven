import assert from 'node:assert/strict'
import test from 'node:test'
import type { Destination, EvacuationMetrics, Requirement } from '../src/api/types'
import {
  REQUIREMENTS,
  canonicalRequirement,
  hasUnmet,
  needTotals,
  requirementLabel,
  unmetLabel,
} from '../src/lib/evac'
import { PLACEMENT_LABEL, PLACEMENT_TONE, isConfirmedPlacement, placementStatus } from '../src/lib/ops'

const metrics = (needs: EvacuationMetrics['needs']): EvacuationMetrics => ({ needs } as EvacuationMetrics)
const destination = (unmet: Requirement[]): Destination => ({ shelter_id: 's1', distance_km: 1, unmet })

test('new supports are listed in the comparison and miss obvious labels', () => {
  for (const requirement of ['equipment_power', 'refrigeration', 'pickup_required'] as Requirement[]) {
    assert.ok(REQUIREMENTS.includes(requirement), requirement)
    assert.doesNotMatch(requirementLabel(requirement), /_/)
    assert.doesNotMatch(unmetLabel(requirement), /_/)
  }
})

test('step_free_access and legacy wheelchair are folded onto wheelchair_accessible', () => {
  assert.equal(canonicalRequirement('step_free_access'), 'wheelchair_accessible')
  assert.equal(canonicalRequirement('wheelchair'), 'wheelchair_accessible')
  assert.equal(canonicalRequirement('refrigeration'), 'refrigeration')
  assert.equal(requirementLabel('step_free_access'), 'Step-free / wheelchair access')
  assert.equal(unmetLabel('wheelchair'), 'No step-free access')
  assert.equal(unmetLabel('future_support'), 'No future support')
})

test('metrics with an alias present do not double count the canonical support', () => {
  const totals = needTotals(metrics([
    { requirement: 'wheelchair_accessible', households: 12, unmet_households: 3 },
    { requirement: 'step_free_access', households: 12, unmet_households: 3 },
    { requirement: 'equipment_power', households: 4, unmet_households: 1 },
  ]))
  assert.deepEqual(totals.get('wheelchair_accessible'), { households: 12, unmet_households: 3 })
  assert.equal(totals.has('step_free_access'), false)
  assert.deepEqual(totals.get('equipment_power'), { households: 4, unmet_households: 1 })
})

test('an alias-only preview still produces the canonical total', () => {
  const totals = needTotals(metrics([
    { requirement: 'step_free_access', households: 7, unmet_households: 2 },
  ]))
  assert.deepEqual(totals.get('wheelchair_accessible'), { households: 7, unmet_households: 2 })
})

test('map and row filters match aliases of the selected support', () => {
  assert.equal(hasUnmet(destination(['step_free_access']), 'wheelchair_accessible'), true)
  assert.equal(hasUnmet(destination(['wheelchair']), 'wheelchair_accessible'), true)
  assert.equal(hasUnmet(destination(['medication']), 'wheelchair_accessible'), false)
  assert.equal(hasUnmet(destination([]), 'any'), false)
  assert.equal(hasUnmet(destination(['pets']), 'any'), true)
  assert.equal(hasUnmet(destination([]), null), true)
})

test('unknown placement status is unreported, never confirmed', () => {
  for (const status of ['confirmed', 'provisional', 'requires_intervention'] as const) {
    assert.equal(placementStatus(status), status)
    assert.ok(PLACEMENT_LABEL[status])
    assert.ok(PLACEMENT_TONE[status])
  }
  assert.equal(placementStatus(undefined), null)
  assert.equal(placementStatus(null), null)
  assert.equal(placementStatus('unknown'), null)
  assert.equal(isConfirmedPlacement(null), false)
  assert.equal(isConfirmedPlacement('provisional'), false)
  assert.equal(isConfirmedPlacement('confirmed'), true)
})

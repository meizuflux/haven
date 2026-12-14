import assert from 'node:assert/strict'
import test from 'node:test'
import type { EvacuationMetrics } from '../src/api/types'
import {
  COMPATIBILITY_MISMATCH_LABEL,
  comparisonHeadline,
  formatDeficits,
  placementTally,
  resourceDeficitRows,
} from '../src/lib/outcomes'

function metrics(overrides: Partial<EvacuationMetrics> = {}): EvacuationMetrics {
  return {
    households: 1000,
    people: 2747,
    unassigned_households: 0,
    households_with_needs: 1200,
    unmet_households: 0,
    needs: [],
    people_over_capacity: 0,
    overcrowded_shelters: 0,
    idle_shelters: 0,
    max_utilization: 0.95,
    min_utilization: 0.2,
    travel: { mean_km: 3.781, p95_km: 7.353, max_km: 11.683, total_km: 3781.037, no_car_mean_km: 3.488 },
    shelters: [],
    ...overrides,
  }
}

function withAdditive(
  base: EvacuationMetrics,
  extra: { placement_outcomes?: Record<string, number>; resource_deficits?: Record<string, number> },
): EvacuationMetrics {
  return { ...base, ...extra } as unknown as EvacuationMetrics
}

test('an absent outcome map is unknown, never all confirmed', () => {
  const tally = placementTally(metrics())
  assert.deepEqual(tally, {
    reported: false,
    confirmed: null,
    provisional: null,
    requiresIntervention: null,
    total: null,
  })
})

test('missing status keys are zero inside a reported outcome map', () => {
  const allConfirmed = placementTally(withAdditive(metrics(), { placement_outcomes: { confirmed: 1000 } }))
  assert.equal(allConfirmed.reported, true)
  assert.equal(allConfirmed.confirmed, 1000)
  assert.equal(allConfirmed.provisional, 0)
  assert.equal(allConfirmed.requiresIntervention, 0)
  assert.equal(allConfirmed.total, 1000)

  const interventionOnly = placementTally(
    withAdditive(metrics(), { placement_outcomes: { requires_intervention: 225 } }),
  )
  assert.equal(interventionOnly.confirmed, 0)
  assert.equal(interventionOnly.provisional, 0)
  assert.equal(interventionOnly.requiresIntervention, 225)
  assert.equal(interventionOnly.total, 225)
})

test('confirmed, provisional and intervention stay separate and sum to one status per household', () => {
  const tally = placementTally(
    withAdditive(metrics(), {
      placement_outcomes: { confirmed: 775, provisional: 25, requires_intervention: 200 },
    }),
  )
  assert.equal(tally.confirmed, 775)
  assert.equal(tally.provisional, 25)
  assert.equal(tally.requiresIntervention, 200)
  assert.equal(tally.total, 1000)
})

test('resource deficits count units, ignore missing keys and keep unknown maps unknown', () => {
  const absent = resourceDeficitRows(metrics())
  assert.deepEqual(absent, { reported: false, rows: [] })
  assert.equal(formatDeficits(absent), 'Not reported')

  const none = resourceDeficitRows(
    withAdditive(metrics(), {
      resource_deficits: { accessible_spaces: 0, powered_spaces: 0, refrigerated_spaces: 0, pet_spaces: 0 },
    }),
  )
  assert.equal(none.reported, true)
  assert.deepEqual(none.rows, [])
  assert.equal(formatDeficits(none), 'None reported')

  const pets = resourceDeficitRows(
    withAdditive(metrics(), {
      resource_deficits: { accessible_spaces: 0, pet_spaces: 416 },
    }),
  )
  assert.deepEqual(pets.rows, [{ resource: 'pet_spaces', label: 'Pet spaces', units: 416 }])
  assert.equal(formatDeficits(pets), 'Pet spaces 416')

  const unknownKey = resourceDeficitRows(
    withAdditive(metrics(), { resource_deficits: { generator_fuel: 3 } }),
  )
  assert.deepEqual(unknownKey.rows, [{ resource: 'generator_fuel', label: 'generator fuel', units: 3 }])
})

test('the headline states zero compatibility mismatches without claiming all needs are met', () => {
  const nearest = metrics({ unmet_households: 450, people_over_capacity: 308 })
  const haven = withAdditive(metrics(), {
    placement_outcomes: { confirmed: 775, requires_intervention: 225 },
    resource_deficits: { accessible_spaces: 0, powered_spaces: 0, refrigerated_spaces: 0, pet_spaces: 416 },
  })
  const sentence = comparisonHeadline(nearest, haven)
  assert.equal(
    sentence,
    'Haven has no household compatibility mismatches, against 450 with nearest-shelter routing; 775 confirmed, 0 provisional and 225 requiring intervention of 1,000 placements; quantified resource deficits remain (pet spaces 416).',
  )
  assert.doesNotMatch(sentence, /every need|all needs|meets every/i)
  assert.match(sentence, /225 requiring intervention/)
  assert.match(sentence, /pet spaces 416/)
})

test('the headline keeps unknown outcomes and deficits unknown', () => {
  const sentence = comparisonHeadline(metrics({ unmet_households: 450 }), metrics())
  assert.equal(
    sentence,
    'Haven has no household compatibility mismatches, against 450 with nearest-shelter routing; placement outcomes were not reported; resource deficits were not reported.',
  )
  assert.doesNotMatch(sentence, /all .* confirmed|none reported/i)
})

test('a reported map with no deficits says none, while a matched plan is fully confirmed', () => {
  const haven = withAdditive(metrics(), {
    placement_outcomes: { confirmed: 1000 },
    resource_deficits: { pet_spaces: 0 },
  })
  const sentence = comparisonHeadline(metrics({ unmet_households: 0 }), haven)
  assert.equal(
    sentence,
    'Neither plan has a household compatibility mismatch; all 1,000 placements confirmed; no quantified resource deficits.',
  )
})

test('the compatibility label describes the narrow household count', () => {
  assert.equal(COMPATIBILITY_MISMATCH_LABEL, 'Household compatibility mismatches')
  assert.doesNotMatch(COMPATIBILITY_MISMATCH_LABEL, /unmet|every|all/i)
})

import assert from 'node:assert/strict'
import test from 'node:test'
import type { EvacuationMetrics, EvacuationPreview } from '../src/api/types'
import {
  DISASTERS_PATH, evacuationPreviewPath, formatDelta, formatKm, loadSeededPreview, summarizePreview,
  travelDelta, travelTradeoff,
} from '../src/lib/landing'

function metrics(overrides: Partial<EvacuationMetrics> = {}): EvacuationMetrics {
  return {
    households: 1000,
    people: 2747,
    unassigned_households: 0,
    households_with_needs: 1200,
    unmet_households: 450,
    needs: [],
    people_over_capacity: 308,
    overcrowded_shelters: 2,
    idle_shelters: 0,
    max_utilization: 2.204,
    min_utilization: 0.157,
    travel: { mean_km: 2.545, p95_km: 4.417, max_km: 6.013, total_km: 2544.888, no_car_mean_km: 2.416 },
    shelters: [],
    ...overrides,
  }
}

function preview(): EvacuationPreview {
  const haven = metrics({
    unmet_households: 0,
    people_over_capacity: 0,
    max_utilization: 0.95,
    travel: { mean_km: 3.781, p95_km: 7.353, max_km: 11.683, total_km: 3781.037, no_car_mean_km: 3.488 },
    shelters: [{}, {}, {}] as EvacuationMetrics['shelters'],
  })
  return {
    disaster_id: 'golden_gate_hurricane',
    generated_at: '2026-12-14T00:00:00Z',
    households: [],
    naive: metrics(),
    personalized: haven,
  }
}

function tradeoff(overrides: Partial<Parameters<typeof travelTradeoff>[0]> = {}) {
  return travelTradeoff({
    nearestKm: 2.545,
    havenKm: 3.781,
    nearestUnmet: 450,
    havenUnmet: 0,
    nearestOverCapacity: 308,
    havenOverCapacity: 0,
    ...overrides,
  })
}

test('landing reads only the immutable public seeded routes', () => {
  assert.equal(DISASTERS_PATH, '/api/demo/disasters')
  assert.equal(
    evacuationPreviewPath('golden_gate_hurricane'),
    '/api/demo/disasters/golden_gate_hurricane/evacuation/preview',
  )
  assert.equal(
    evacuationPreviewPath('scenario/with spaces'),
    '/api/demo/disasters/scenario%2Fwith%20spaces/evacuation/preview',
  )
  assert.doesNotMatch(DISASTERS_PATH, /operator|resident/)
})

test('loading the preview uses the seeded list then the encoded preview path', async () => {
  const calls: { path: string; signal?: AbortSignal }[] = []
  const seeded = preview()
  const fetcher = async (path: string, init: { signal?: AbortSignal }) => {
    calls.push({ path, signal: init.signal })
    if (path === DISASTERS_PATH) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          disasters: [{ id: 'golden_gate_hurricane', name: 'Hurricane Irene', affected_area: 'Naples, FL' }],
        }),
      }
    }
    return { ok: true, status: 200, json: async () => seeded }
  }
  const controller = new AbortController()
  const loaded = await loadSeededPreview(fetcher, controller.signal)
  assert.deepEqual(calls.map((call) => call.path), [DISASTERS_PATH, evacuationPreviewPath('golden_gate_hurricane')])
  assert.ok(calls.every((call) => call.signal === controller.signal))
  assert.equal(loaded.scenario, 'Hurricane Irene')
  assert.equal(loaded.area, 'Naples, FL')
  assert.equal(loaded.preview.personalized.unmet_households, 0)
})

test('loading the preview fails on a non-ok response or an empty seed list', async () => {
  const abort = new AbortController()
  await assert.rejects(
    loadSeededPreview(async () => ({ ok: false, status: 404, json: async () => ({}) }), abort.signal),
    /Seeded disasters request failed: 404/,
  )

  const previewFails = async (path: string) => path === DISASTERS_PATH
    ? { ok: true, status: 200, json: async () => ({ disasters: [{ id: 'x', name: 'X', affected_area: 'Y' }] }) }
    : { ok: false, status: 500, json: async () => ({}) }
  await assert.rejects(loadSeededPreview(previewFails, abort.signal), /Seeded preview request failed: 500/)

  await assert.rejects(
    loadSeededPreview(async () => ({ ok: true, status: 200, json: async () => ({ disasters: [] }) }), abort.signal),
    /No seeded scenario/,
  )
})

test('landing figures come from the seeded preview, not local constants', () => {
  const summary = summarizePreview(preview())
  assert.equal(summary.households, 1000)
  assert.equal(summary.people, 2747)
  assert.equal(summary.shelters, 3)
  assert.equal(summary.unmetNearest, 450)
  assert.equal(summary.unmetHaven, 0)
  assert.equal(summary.overCapacityNearest, 308)
  assert.equal(summary.overCapacityHaven, 0)
  assert.equal(summary.requiresInterventionNearest, null)
  assert.equal(summary.requiresInterventionHaven, null)
  assert.equal(summary.deficitsHaven, 'Not reported')
  assert.equal(summary.meanNearestKm, 2.545)
  assert.equal(summary.meanHavenKm, 3.781)
  assert.equal(summary.travelDeltaKm?.toFixed(3), '1.236')
})

test('landing surfaces reported placement outcomes and resource deficits', () => {
  const seeded = preview()
  const haven = {
    ...seeded.personalized,
    placement_outcomes: { confirmed: 775, provisional: 0, requires_intervention: 225 },
    resource_deficits: { accessible_spaces: 0, powered_spaces: 0, refrigerated_spaces: 0, pet_spaces: 416 },
  } as unknown as EvacuationMetrics
  const summary = summarizePreview({ ...seeded, personalized: haven })
  assert.equal(summary.unmetHaven, 0)
  assert.equal(summary.requiresInterventionHaven, 225)
  assert.equal(summary.requiresInterventionNearest, null)
  assert.equal(summary.deficitsHaven, 'Pet spaces 416')
})

test('travel comparison handles a longer, shorter or unavailable trip', () => {
  assert.equal(travelDelta(metrics(), metrics()), 0)
  assert.ok((travelDelta(metrics(), metrics({ travel: { ...metrics().travel, mean_km: 1.5 } })) ?? 0) < 0)
  assert.equal(travelDelta(metrics(), metrics({ travel: { ...metrics().travel, mean_km: null } })), null)
  assert.equal(formatKm(null), '—')
  assert.equal(formatKm(3.781), '3.8 km')
  assert.equal(formatDelta(null), '—')
  assert.equal(formatDelta(0.01), 'same')
  assert.equal(formatDelta(1.236), '+1.2 km')
  assert.equal(formatDelta(-0.42), '−0.4 km')
})

test('the trade-off sentence reports the observed counts, not a guaranteed improvement', () => {
  assert.equal(
    tradeoff(),
    'Haven adds 1.2 km of simulated straight-line travel; household compatibility mismatches fall from 450 to 0 households and capacity overflow falls from 308 to 0 people.',
  )
  assert.equal(
    tradeoff({ nearestKm: 3.7, havenKm: 3.75 }),
    'Simulated straight-line travel is about the same; household compatibility mismatches fall from 450 to 0 households and capacity overflow falls from 308 to 0 people.',
  )
  assert.equal(
    tradeoff({ nearestKm: 2.5, havenKm: 2.0 }),
    'Haven shortens simulated straight-line travel by 0.5 km; household compatibility mismatches fall from 450 to 0 households and capacity overflow falls from 308 to 0 people.',
  )
  assert.equal(tradeoff({ nearestKm: null }), 'Travel comparison unavailable for this scenario.')
})

test('the trade-off sentence never turns a zero mismatch count into every need met', () => {
  const sentence = tradeoff({
    nearestUnmet: 0,
    havenUnmet: 0,
    nearestOverCapacity: 0,
    havenOverCapacity: 0,
    requiresInterventionNearest: 300,
    requiresInterventionHaven: 225,
  })
  assert.equal(
    sentence,
    'Haven adds 1.2 km of simulated straight-line travel; placements requiring intervention fall from 300 to 225.',
  )
  assert.doesNotMatch(sentence, /every|all needs|meets/i)
  assert.equal(
    tradeoff({
      nearestUnmet: 0,
      havenUnmet: 0,
      nearestOverCapacity: 0,
      havenOverCapacity: 0,
      requiresInterventionNearest: 225,
      requiresInterventionHaven: 225,
    }),
    'Haven adds 1.2 km of simulated straight-line travel; 225 placements still require intervention.',
  )
  assert.equal(
    tradeoff({ nearestUnmet: 0, havenUnmet: 0, nearestOverCapacity: 0, havenOverCapacity: 0 }),
    'Haven adds 1.2 km of simulated straight-line travel; household compatibility mismatches and capacity overflow are unchanged.',
  )
})

test('equal or worse outcomes are described neutrally, without an "only Haven" claim', () => {
  const equal = tradeoff({ nearestUnmet: 0, nearestOverCapacity: 0 })
  assert.equal(
    equal,
    'Haven adds 1.2 km of simulated straight-line travel; household compatibility mismatches and capacity overflow are unchanged.',
  )
  assert.doesNotMatch(equal, /only|fewer|every/i)
  const worse = tradeoff({ nearestUnmet: 0, nearestOverCapacity: 0, havenUnmet: 120, havenOverCapacity: 40 })
  assert.equal(
    worse,
    'Haven adds 1.2 km of simulated straight-line travel; household compatibility mismatches rise from 0 to 120 households and capacity overflow rises from 0 to 40 people.',
  )
  assert.doesNotMatch(worse, /only|fewer|every|meets/i)
  assert.equal(
    tradeoff({ nearestUnmet: 450, havenUnmet: 450 }),
    'Haven adds 1.2 km of simulated straight-line travel; capacity overflow falls from 308 to 0 people.',
  )
})

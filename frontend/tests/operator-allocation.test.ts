import assert from 'node:assert/strict'
import test from 'node:test'
import {
  allocationDraftPath,
  allocationPublishPath,
  diagnosticsColumns,
  formatSeconds,
  isStaleDraftConflict,
  kmDelta,
  solverStatusLabel,
  solverStatusTone,
} from '../src/lib/allocation'

test('allocation paths are relative to the transport prefix and encode the disaster', () => {
  assert.equal(allocationDraftPath('golden_gate_hurricane'), '/disasters/golden_gate_hurricane/allocation/draft')
  assert.equal(allocationPublishPath('a/b c'), '/disasters/a%2Fb%20c/allocation/publish')
})

test('solver statuses distinguish optimal, feasible and timed out results', () => {
  assert.equal(solverStatusLabel('OPTIMAL'), 'Proven optimal')
  assert.equal(solverStatusLabel('FEASIBLE'), 'Feasible, not proven optimal')
  assert.equal(solverStatusLabel('TIME_LIMIT'), 'Timed out — best feasible plan')
  assert.equal(solverStatusLabel('INFEASIBLE'), 'No feasible assignment')
  assert.equal(solverStatusLabel('CUSTOM_STATE'), 'CUSTOM_STATE')
  assert.equal(solverStatusTone('OPTIMAL'), 't-green')
  assert.equal(solverStatusTone('TIME_LIMIT'), 't-amber')
  assert.equal(solverStatusTone('NO_DESTINATION'), 't-red')
})

test('diagnostics hide value and bound when the solver did not report them', () => {
  assert.deepEqual(diagnosticsColumns([]), { value: false, bound: false })
  assert.deepEqual(
    diagnosticsColumns([
      { objective: 'unmet', status: 'OPTIMAL' },
      { objective: 'travel', status: 'OPTIMAL', value: 12.5 },
    ]),
    { value: true, bound: false },
  )
  assert.deepEqual(
    diagnosticsColumns([{ objective: 'travel', status: 'TIME_LIMIT', value: 12.5, bound: 11.2 }]),
    { value: true, bound: true },
  )
})

test('runtime and travel deltas are labelled without inventing values', () => {
  assert.equal(formatSeconds(0.42), '420 ms')
  assert.equal(formatSeconds(3.125), '3.13 s')
  assert.equal(formatSeconds(Number.NaN), 'Not reported')
  assert.equal(kmDelta(null), 'Not reported')
  assert.equal(kmDelta(0), 'No change')
  assert.equal(kmDelta(1.24), '+1.2 km')
  assert.equal(kmDelta(-1.24), '−1.2 km')
})

test('only the backend stale-draft conflict marks a draft stale', () => {
  assert.equal(isStaleDraftConflict({ code: 'allocation_draft_stale', status: 409 }), true)
  assert.equal(isStaleDraftConflict({ code: 'allocation_inactive', status: 409 }), false)
  assert.equal(isStaleDraftConflict({ code: 'stale_revision', status: 409 }), false)
  assert.equal(isStaleDraftConflict(new Error('conflict')), false)
  assert.equal(isStaleDraftConflict(null), false)
})

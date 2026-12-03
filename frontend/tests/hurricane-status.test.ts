import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveHurricanePhase } from '../src/lib/hurricane'
import { nextSyncTime } from '../src/lib/refresh'
import type { HurricaneStatus } from '../src/api/types'

const disasterId = 'golden_gate_hurricane'
const otherDisasterId = 'other_disaster'

const status = (phase: 'peace' | 'active', id = disasterId): HurricaneStatus => ({
  disaster_id: id,
  phase,
  hurricane: phase === 'active' ? { name: 'Hurricane Delia', category: 4 } : null,
  started_at: phase === 'active' ? '2026-12-02T12:00:00Z' : null,
  updated_at: phase === 'active' ? '2026-12-02T12:00:00Z' : null,
})

test('a successful status response keeps its phase', () => {
  assert.equal(resolveHurricanePhase(status('peace'), disasterId, true, null), 'peace')
  assert.equal(resolveHurricanePhase(status('active'), disasterId, true, null), 'active')
})

test('a failed status request is unavailable, never peace, even with cached data', () => {
  // Cached statuses from earlier successful polls must not be treated as current.
  assert.equal(resolveHurricanePhase(status('peace'), disasterId, true, 'Could not reach the Haven server.'), 'unavailable')
  assert.equal(resolveHurricanePhase(status('active'), disasterId, true, 'Could not reach the Haven server.'), 'unavailable')
  assert.equal(resolveHurricanePhase(null, disasterId, true, 'Could not reach the Haven server.'), 'unavailable')

  // Any non-null error string is a failure, even an empty one.
  assert.equal(resolveHurricanePhase(status('peace'), disasterId, true, ''), 'unavailable')
  assert.equal(resolveHurricanePhase(null, disasterId, true, ''), 'unavailable')
})

test('the first status request is unknown until it resolves', () => {
  assert.equal(resolveHurricanePhase(null, disasterId, false, null), null)
  assert.equal(resolveHurricanePhase(status('active', otherDisasterId), disasterId, false, null), null)
})

test('a status from another disaster is never shown as the current phase', () => {
  // The provider can render once after a disaster switch before its effect
  // clears the old snapshot; the stale active status must not leak through.
  assert.equal(resolveHurricanePhase(status('active', otherDisasterId), disasterId, true, null), 'unavailable')
  assert.equal(resolveHurricanePhase(status('peace', otherDisasterId), disasterId, true, null), 'unavailable')
  assert.equal(resolveHurricanePhase(status('active', otherDisasterId), null, true, null), 'unavailable')
})

test('a completed request without a usable status is unavailable, and later success recovers', () => {
  // Both clients synthesize a peace HurricaneStatus, so a missing status after
  // a completed poll means no usable response, not peace.
  assert.equal(resolveHurricanePhase(null, disasterId, true, null), 'unavailable')

  // Failure makes the phase unavailable; a later successful poll restores it.
  const failed = resolveHurricanePhase(status('peace'), disasterId, true, 'offline')
  assert.equal(failed, 'unavailable')
  assert.equal(resolveHurricanePhase(status('peace'), disasterId, true, null), 'peace')
  assert.equal(resolveHurricanePhase(status('active'), disasterId, true, null), 'active')
})

test('sync time only advances when at least one collection request succeeded', () => {
  const previous = '2026-12-02T12:00:00Z'
  const rejected: PromiseRejectedResult = { status: 'rejected', reason: new Error('offline') }
  const fulfilled: PromiseFulfilledResult<null> = { status: 'fulfilled', value: null }

  assert.equal(nextSyncTime([rejected, rejected], previous, '2026-12-02T12:01:00Z'), previous)
  assert.equal(nextSyncTime([], previous, '2026-12-02T12:01:00Z'), previous)
  assert.equal(nextSyncTime([fulfilled, rejected], previous, '2026-12-02T12:01:00Z'), '2026-12-02T12:01:00Z')
})

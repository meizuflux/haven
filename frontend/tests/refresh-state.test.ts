import assert from 'node:assert/strict'
import test from 'node:test'
import { isCurrentResponse, nextSyncTime, sectionState } from '../src/lib/refresh'

test('a section is loading until its first read arrives', () => {
  assert.equal(sectionState(false, null), 'loading')
  assert.equal(sectionState(false, undefined), 'loading')
})

test('a successful section is live, and a later failure keeps it stale', () => {
  assert.equal(sectionState(true, null), 'live')
  assert.equal(sectionState(true, 'offline'), 'stale')
  // Any non-null error string is a failure, even an empty one.
  assert.equal(sectionState(true, ''), 'stale')
})

test('a failed first read is unavailable, never an empty success', () => {
  assert.equal(sectionState(false, 'offline'), 'unavailable')
  assert.equal(sectionState(false, ''), 'unavailable')
})

test('a successful recovery clears the stale status', () => {
  assert.equal(sectionState(true, 'offline'), 'stale')
  assert.equal(sectionState(true, null), 'live')
})

test('a response is ignored after a disaster switch or a newer refresh', () => {
  assert.equal(isCurrentResponse('a', 'a', 1, 1), true)
  assert.equal(isCurrentResponse(null, null, 0, 0), true)

  // The selected disaster changed while the request was in flight.
  assert.equal(isCurrentResponse('a', 'b', 1, 1), false)
  assert.equal(isCurrentResponse('a', null, 1, 1), false)

  // A newer poll started, so this response belongs to an older snapshot.
  assert.equal(isCurrentResponse('a', 'a', 1, 2), false)
})

test('sync time only advances when at least one collection request succeeded', () => {
  const previous = '2026-12-02T12:00:00Z'
  const rejected: PromiseRejectedResult = { status: 'rejected', reason: new Error('offline') }
  const fulfilled: PromiseFulfilledResult<null> = { status: 'fulfilled', value: null }

  assert.equal(nextSyncTime([rejected, rejected], previous, '2026-12-02T12:01:00Z'), previous)
  assert.equal(nextSyncTime([], previous, '2026-12-02T12:01:00Z'), previous)
  assert.equal(nextSyncTime([fulfilled, rejected], previous, '2026-12-02T12:01:00Z'), '2026-12-02T12:01:00Z')
})

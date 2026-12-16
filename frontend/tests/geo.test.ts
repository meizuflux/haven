import assert from 'node:assert/strict'
import test from 'node:test'
import { isFiniteNumber, isValidCoordinate, validLatitude, validLocation, validLongitude, validPoint } from '../src/lib/geo'

test('coordinates discard NaN, Infinity and out-of-range values', () => {
  assert.equal(isValidCoordinate(Number.NaN, -81.5), false)
  assert.equal(isValidCoordinate(26.2, Number.NaN), false)
  assert.equal(isValidCoordinate(Number.POSITIVE_INFINITY, -81.5), false)
  assert.equal(isValidCoordinate(91, -81.5), false)
  assert.equal(isValidCoordinate(-90.1, -81.5), false)
  assert.equal(isValidCoordinate(26.2, 180.5), false)
  assert.equal(isValidCoordinate(26.2, -180.1), false)
  assert.equal(isValidCoordinate(-90, 180), true)
  assert.equal(isValidCoordinate(90, -180), true)
  assert.equal(validLatitude(26), true)
  assert.equal(validLongitude(-81), true)
  assert.equal(isFiniteNumber(0), true)
  assert.equal(isFiniteNumber('0'), false)
})

test('locations and Leaflet points are only returned for valid coordinates', () => {
  assert.equal(validLocation({ latitude: Number.NaN, longitude: 1 }), false)
  assert.equal(validLocation(null), false)
  assert.equal(validLocation({ latitude: 26.2, longitude: -81.6 }), true)
  assert.deepEqual(validPoint(26.2, -81.6), [26.2, -81.6])
  assert.equal(validPoint(Number.NaN, -81.6), null)
})

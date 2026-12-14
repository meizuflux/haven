import assert from 'node:assert/strict'
import test from 'node:test'
import { NAV_GROUPS } from '../src/lib/nav'

const labels = (index: number) => NAV_GROUPS[index].items.map((item) => item.label)
const paths = NAV_GROUPS.flatMap((group) => group.items.map((item) => item.to))

test('primary navigation groups planning before response', () => {
  assert.deepEqual(NAV_GROUPS.map((group) => group.label), ['Planning', 'Response'])
  assert.deepEqual(labels(0), ['Command center', 'Compare plans', 'Operations map', 'Families'])
  assert.deepEqual(labels(1), ['Alerts', 'Broadcasts', 'Family reports'])
})

test('plan comparison stays discoverable in planning navigation', () => {
  assert.ok(paths.includes('/evacuation-preview'))
  assert.equal(NAV_GROUPS[0].items.find((item) => item.to === '/evacuation-preview')?.label, 'Compare plans')
})

test('preview-only logistics links are not part of primary navigation', () => {
  for (const path of paths) assert.ok(!path.startsWith('/logistics'), `${path} should not be primary nav`)
  assert.equal(new Set(paths).size, paths.length, 'each destination appears once')
})

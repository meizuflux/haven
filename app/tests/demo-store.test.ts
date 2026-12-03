import assert from 'node:assert/strict'
import test from 'node:test'

class MemoryStorage {
  private values = new Map<string, string>()
  get length() { return this.values.size }
  clear() { this.values.clear() }
  getItem(key: string) { return this.values.get(key) ?? null }
  key(index: number) { return [...this.values.keys()][index] ?? null }
  removeItem(key: string) { this.values.delete(key) }
  setItem(key: string, value: string) { this.values.set(key, value) }
}

const memory = new MemoryStorage()
Object.defineProperty(globalThis, 'localStorage', { value: memory, configurable: true })

test('resident overlay persists household edits, keeps reports and restores on reset', async () => {
  const store = await import('../src/demo/store')
  const current = {
    id: store.DEMO_RESIDENT_ID, disaster_id: 'golden_gate_hurricane', adults: 1, children: 0,
    location: { latitude: 26.31, longitude: -81.58 },
    needs: { pets: false, immediate_medication: true, medical_notes: null, accessibility_notes: null, other_special_care: null },
    resources: { has_car: false }, created_at: '2026-12-02T00:00:00Z', updated_at: '2026-12-02T00:00:00Z',
  }

  await store.updateFamily(current.id, current, { adults: 3 })
  assert.equal(store.getOverlay().families?.[current.id]?.adults, 3)
  assert.equal(store.mergeFamilies([current], store.getOverlay())[0]?.adults, 3)

  await store.addReport({
    id: 'report-test', family_id: current.id, type: 'need_help', message: 'Need water',
    location: null, status: 'received', client_request_id: 'test', created_at: new Date().toISOString(),
  })
  assert.ok(store.mergeReports([], store.getOverlay()).some((report) => report.id === 'report-test'))

  // A different browser profile has no overlay, so the base API household is unchanged.
  assert.equal(store.mergeFamilies([current], { version: store.DEMO_OVERLAY_VERSION })[0]?.adults, 1)

  memory.setItem('haven:resident:family_0062', JSON.stringify({ checked: ['water'], messages: [] }))
  store.resetDemo()
  assert.equal(store.getOverlay().families, undefined)
  assert.equal(store.getOverlay().reports, undefined)
  assert.equal(memory.getItem('haven:resident:family_0062'), null)
  assert.ok(store.getResetAt())
})

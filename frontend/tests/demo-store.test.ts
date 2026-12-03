import assert from 'node:assert/strict'
import test from 'node:test'

class MemoryStorage implements Storage {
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

test('browser overlay persists visitor edits, isolates profiles and resets', async () => {
  const store = await import('../src/demo/store')
  const core = await import('../src/demo/core')
  const types = await import('../src/demo/types')

  assert.deepEqual(store.loadDemo(), { version: types.DEMO_OVERLAY_VERSION })

  const hurricane = await store.demoActions.initiate({
    disasterId: 'golden_gate_hurricane', affectedArea: 'Golden Gate Estates, Naples, Florida',
    householdCount: 1000, name: 'Hurricane Test', category: 3,
  })
  assert.equal(hurricane.phase, 'active')
  const stored = JSON.parse(memory.getItem(types.DEMO_STORAGE_KEY) ?? '{}') as types.DemoOverlay
  assert.equal(stored.hurricane?.phase, 'active')
  assert.ok(stored.updates?.some((update) => update.title === 'Hurricane Test evacuation order'))
  assert.ok((memory.getItem(types.DEMO_STORAGE_KEY) ?? '').length < 10_000)

  // The base API still supplies ordinary updates; the overlay adds the local broadcast.
  const baseUpdates = [{ id: 'update_seed', disaster_id: 'golden_gate_hurricane', title: 'Seed', message: 'm', severity: 'info' as const, published_at: '2026-12-02T00:00:00Z' }]
  assert.equal(core.applyUpdates(baseUpdates, stored).length, 2)

  // Another browser profile's empty overlay contains none of this progress.
  const other: types.DemoOverlay = { version: types.DEMO_OVERLAY_VERSION }
  assert.equal(core.applyUpdates(baseUpdates, other).length, 1)
  assert.equal(other.hurricane, undefined)

  memory.setItem('haven:resident:family_0062', JSON.stringify({ checked: ['water'], messages: [] }))
  store.resetDemo()
  const reset = store.demoOverlay()
  assert.equal(reset.hurricane, undefined)
  assert.equal(reset.updates, undefined)
  assert.equal(memory.getItem('haven:resident:family_0062'), null)
  assert.ok(reset.reset_at)
})

test('overlay merges household edits and report status for the resident view', async () => {
  const store = await import('../src/demo/store')
  const core = await import('../src/demo/core')
  store.resetDemo()
  const current = {
    id: 'family_0062', disaster_id: 'golden_gate_hurricane', adults: 1, children: 0,
    location: { latitude: 26.31, longitude: -81.58 },
    needs: { pets: false, immediate_medication: true, medical_notes: null, accessibility_notes: null, other_special_care: null },
    resources: { has_car: false }, created_at: '2026-12-02T00:00:00Z', updated_at: '2026-12-02T00:00:00Z',
  }
  const edited = core.patchFamily(store.demoOverlay(), current, current.id, { adults: 3 })
  assert.equal(edited.adults, 3)
  assert.equal(core.applyFamilies([current], store.demoOverlay())[0]?.adults, 3)
})

test('live authenticated client is default when VITE_DEMO_MODE is unset', async () => {
  const mode = await import('../src/demo/mode')
  const apiIndex = await import('../src/api/index')
  const live = await import('../src/api/live')
  assert.equal(mode.isDemoMode, false)
  assert.equal(apiIndex.api, live.liveApi)
})

test('demo overlay scopes updates, activity, shelters and reports by disaster and preserves family pagination', async () => {
  const core = await import('../src/demo/core')
  const client = await import('../src/demo/client')

  const familyPage1 = [{
    id: 'family_0001', disaster_id: 'golden_gate_hurricane', adults: 2, children: 0,
    location: { latitude: 26.3, longitude: -81.5 },
    needs: { pets: false, immediate_medication: false, medical_notes: null, accessibility_notes: null, other_special_care: null },
    resources: { has_car: true }, created_at: '2026-12-02T00:00:00Z', updated_at: '2026-12-02T00:00:00Z',
  }]
  const familyOtherPage = { ...familyPage1[0], id: 'family_0062', adults: 4 }
  const overlay = core.emptyOverlay()
  overlay.families = { family_0062: familyOtherPage }

  // Paginated family results must never append out-of-slice families from the overlay.
  const mergedPage = core.applyFamilies(familyPage1, overlay, 'golden_gate_hurricane')
  assert.deepEqual(mergedPage?.map((f) => f.id), ['family_0001'])

  // Updates, activity, shelters, and reports filter to the requested disaster_id.
  const { overlay: withBroadcast, update } = core.publishUpdate(
    overlay,
    {
      disaster_id: 'other_disaster',
      title: 'Shelter 08 notice',
      message: 'Bring ID',
      severity: 'warning',
      target: { type: 'shelter', shelter_id: 'shelter_08' },
    },
    'Estates Elementary',
  )
  assert.equal(update.target?.type, 'shelter')
  assert.ok(withBroadcast.activity?.[0]?.summary.includes('families assigned to Estates Elementary'))
  assert.equal(core.applyUpdates([], withBroadcast, 'golden_gate_hurricane').length, 0)
  assert.equal(core.applyUpdates([], withBroadcast, 'other_disaster').length, 1)
  assert.equal(core.applyActivity([], withBroadcast, 'golden_gate_hurricane').length, 0)
  assert.equal(core.applyActivity([], withBroadcast, 'other_disaster').length, 1)

  core.addReport(withBroadcast, {
    id: 'rep_other', family_id: 'family_9999', disaster_id: 'other_disaster',
    type: 'need_help', message: 'Help', location: null, status: 'received',
    client_request_id: 'req1', created_at: '2026-12-02T00:00:00Z',
  })
  assert.equal(core.applyReports([], withBroadcast, 'golden_gate_hurricane').length, 0)
  assert.equal(core.applyReports([], withBroadcast, 'other_disaster').length, 1)

  await assert.rejects(() => client.demoApi.updateFamily('family_0062', { adults: 3 }), /disabled in the public demo/)
  await assert.rejects(() => client.demoApi.generatePlan('family_0062'), /disabled in the public demo/)
  await assert.rejects(() => client.demoApi.updateShelter('shelter_01', { status: 'closed' }), /disabled in the public demo/)
})

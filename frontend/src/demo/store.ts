import {
  addReport,
  applyFamilies,
  applyPlans,
  applyReports,
  applyShelters,
  applyUpdates,
  cloneOverlay,
  createShelter,
  emptyOverlay,
  initiateEvacuation,
  isDemoOverlay,
  patchFamily,
  patchReport,
  patchShelter,
  publishUpdate,
  regeneratePlan,
  resetEvacuation,
} from './core'
import { DEMO_OVERLAY_VERSION, DEMO_STORAGE_KEY, type DemoOverlay } from './types'

type Listener = (reason: 'mutation' | 'reset' | 'external') => void

let overlay: DemoOverlay = emptyOverlay()
let loaded = false
let storageBound = false
let loadError: Error | null = null
const listeners = new Set<Listener>()

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

function readOverlay(): DemoOverlay {
  const store = storage()
  if (!store) return emptyOverlay()
  try {
    const raw = store.getItem(DEMO_STORAGE_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : null
    return isDemoOverlay(parsed) ? parsed : emptyOverlay()
  } catch {
    return emptyOverlay()
  }
}

function persist(next: DemoOverlay) {
  try {
    storage()?.setItem(DEMO_STORAGE_KEY, JSON.stringify(next))
  } catch {
    // A private-mode or full-quota browser still works for this page; only persistence is lost.
  }
}

function emit(reason: 'mutation' | 'reset' | 'external' = 'mutation') {
  for (const listener of listeners) listener(reason)
}

function bindStorage() {
  if (storageBound || typeof window === 'undefined') return
  storageBound = true
  window.addEventListener('storage', (event) => {
    if (event.key !== DEMO_STORAGE_KEY) return
    try {
      const parsed: unknown = event.newValue ? JSON.parse(event.newValue) : null
      overlay = isDemoOverlay(parsed) ? parsed : emptyOverlay()
      emit('external')
    } catch {
      // Ignore another tab writing an unreadable value.
    }
  })
  // The demo shell can reset without a full page reload.
  window.addEventListener('haven:demo-reset', () => {
    void resetDemo()
  })
  window.addEventListener('message', (event) => {
    if (event.origin === window.location.origin && event.data?.type === 'haven:demo-reset') void resetDemo()
  })
}

/** Load this browser profile's editable overlay once. The preseeded API remains the base model. */
export function loadDemo(): DemoOverlay {
  if (!loaded) {
    bindStorage()
    overlay = readOverlay()
    loaded = true
    loadError = null
  }
  return overlay
}

export function demoOverlay(): DemoOverlay {
  return loadDemo()
}

export function demoError(): Error | null {
  return loadError
}

export function subscribeDemo(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function mutateDemo<T>(fn: (draft: DemoOverlay) => T): T {
  const draft = cloneOverlay(loadDemo())
  const result = fn(draft)
  overlay = draft
  persist(draft)
  emit('mutation')
  return result
}

/** Reset the current browser profile to the starting scenario. The seeded API is not changed. */
export function resetDemo(): DemoOverlay {
  overlay = { ...emptyOverlay(), reset_at: new Date().toISOString() }
  persist(overlay)
  // The resident build keeps checklist ticks and unsent messages under this key.
  try {
    storage()?.removeItem('haven:resident:family_0062')
  } catch {
    // Ignore storage restrictions.
  }
  loadError = null
  emit('reset')
  return overlay
}

export const demoActions = {
  initiate(input: Parameters<typeof initiateEvacuation>[1]) {
    return mutateDemo((draft) => {
      if (draft.hurricane?.phase === 'active') throw new Error('A hurricane is already active.')
      if (!input.name.trim() || input.name.trim().length > 60) throw new Error('Hurricane name must be 1 to 60 characters.')
      const result = initiateEvacuation(draft, { ...input, name: input.name.trim() })
      Object.assign(draft, result.overlay)
      return result.hurricane
    })
  },

  resetHurricane() {
    return mutateDemo((draft) => {
      const next = resetEvacuation(draft)
      Object.assign(draft, next)
      return draft.hurricane
    })
  },

  publish(input: Parameters<typeof publishUpdate>[1], shelterName?: string) {
    return mutateDemo((draft) => {
      const result = publishUpdate(draft, input, shelterName)
      Object.assign(draft, result.overlay)
      return result.update
    })
  },

  updateFamily(id: string, current: Parameters<typeof patchFamily>[1], patch: Parameters<typeof patchFamily>[3]) {
    return mutateDemo((draft) => patchFamily(draft, current, id, patch))
  },

  updateShelter(id: string, current: Parameters<typeof patchShelter>[1], patch: Parameters<typeof patchShelter>[3]) {
    return mutateDemo((draft) => patchShelter(draft, current, id, patch))
  },

  createShelter(input: Parameters<typeof createShelter>[1]) {
    return mutateDemo((draft) => createShelter(draft, input))
  },

  regeneratePlan(existing: Parameters<typeof regeneratePlan>[1]) {
    return mutateDemo((draft) => regeneratePlan(draft, existing))
  },

  updateReport(current: Parameters<typeof patchReport>[1], status: Parameters<typeof patchReport>[2]) {
    return mutateDemo((draft) => patchReport(draft, current, status))
  },

  addReport(report: Parameters<typeof addReport>[1]) {
    return mutateDemo((draft) => addReport(draft, report))
  },
}

export const demoMerge = {
  families: applyFamilies,
  shelters: applyShelters,
  plans: applyPlans,
  updates: applyUpdates,
  reports: applyReports,
  addFamily(overlay: DemoOverlay, family: Parameters<typeof patchFamily>[1]) {
    overlay.families = { ...(overlay.families ?? {}), [family.id]: family }
    return family
  },
  version: DEMO_OVERLAY_VERSION,
}

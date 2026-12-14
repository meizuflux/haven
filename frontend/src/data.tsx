import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { api, ApiError, type LiveApi } from './api'
import { useAuth } from './auth'
import { isDemoMode } from './demo/mode'
import { resetDemoSession } from './api/live'
import { resolveHurricanePhase, type HurricanePhaseState } from './lib/hurricane'
import { isCurrentResponse, nextSyncTime } from './lib/refresh'
import type {
  ActivityEntry,
  AlertPage,
  Disaster,
  HurricaneStatus,
  Report,
  Shelter,
  Update,
} from './api/types'

type Collections = {
  shelters: Shelter[]
  updates: Update[]
  reports: Report[]
  activity: ActivityEntry[]
  alerts: AlertPage | null
  hurricane: HurricaneStatus | null
}

type CollectionKey = keyof Collections
type Errors = Record<string, string | null>
type LoadedSections = Record<CollectionKey, boolean>

type DataContextValue = Collections & {
  disasters: Disaster[]
  disasterId: string | null
  disaster: Disaster | null
  setDisasterId: (id: string | null) => void
  errors: Errors
  lastSync: string | null
  loaded: boolean
  /** Per-source success: false means the first read for this disaster has not arrived. */
  loadedSections: LoadedSections
  /** True while the latest request batch is in flight. */
  pending: boolean
  /** Peace/active only when the latest status request succeeded; unavailable on failure. */
  hurricanePhase: HurricanePhaseState | null
  refresh: () => Promise<void>
  mutate: <T>(fn: (client: LiveApi, disasterId: string) => Promise<T>) => Promise<T>
  /** Restore this browser profile to the versioned starting scenario. */
  resetDemo: () => Promise<void>
}

// One provider loads every collection for the selected disaster and polls it,
// so every page reads from the same snapshot.
const DataContext = createContext<DataContextValue | null>(null)
const POLL_MS = 12_000

const COLLECTIONS: { [K in CollectionKey]: (disasterId: string) => Promise<Collections[K]> } = {
  shelters: (d) => api.listShelters(d),
  updates: (d) => api.listUpdates(d),
  reports: (d) => api.listReports(d),
  activity: (d) => api.listActivity(d),
  alerts: (d) => api.listAlerts(d),
  hurricane: (d) => api.getHurricane(d),
}
const COLLECTION_KEYS = Object.keys(COLLECTIONS) as CollectionKey[]
const EMPTY: Collections = {
  shelters: [],
  updates: [],
  reports: [],
  activity: [],
  alerts: null,
  hurricane: null,
}
const NOT_LOADED: LoadedSections = {
  shelters: false,
  updates: false,
  reports: false,
  activity: false,
  alerts: false,
  hurricane: false,
}

export function DataProvider({ children }: { children: ReactNode }) {
  const { expire, ready } = useAuth()
  const [disasters, setDisasters] = useState<Disaster[]>([])
  const [disasterId, setDisasterId] = useState<string | null>(() => {
    try {
      return localStorage.getItem('haven-disaster') || null
    } catch {
      return null
    }
  })
  const [data, setData] = useState<Collections>(EMPTY)
  const [errors, setErrors] = useState<Errors>({})
  const [lastSync, setLastSync] = useState<string | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [loadedSections, setLoadedSections] = useState<LoadedSections>(NOT_LOADED)
  const [pending, setPending] = useState(false)
  const current = useRef<string | null>(disasterId)
  const refreshSeq = useRef(0)
  const disastersFailed = useRef(false)

  const fail = useCallback(
    (key: string, e: unknown) => {
      if (e instanceof ApiError && e.status === 401) return expire()
      setErrors((x) => ({
        ...x,
        [key]: e instanceof Error ? e.message : 'Unknown error',
      }))
    },
    [expire],
  )

  const loadDisasters = useCallback(() => {
    return api
      .listDisasters()
      .then((list) => {
        setDisasters(list)
        disastersFailed.current = false
        setErrors((prev) => ({ ...prev, disasters: null }))
        setDisasterId((cur) =>
          list.some((d) => d.id === cur)
            ? cur
            : (list.find((d) => d.status === 'active') || list[0])?.id ?? null,
        )
      })
      .catch((e) => {
        disastersFailed.current = true
        fail('disasters', e)
      })
  }, [fail])

  useEffect(() => {
    if (!ready) return
    void loadDisasters()
  }, [loadDisasters, ready])

  const refresh = useCallback(async () => {
    if (!ready) return
    const d = current.current
    // Retry the incident list even when no incident is selected. A failed first
    // load leaves no id, so requiring one here would strand the refresh button.
    if (disastersFailed.current) void loadDisasters()
    if (!d) return
    const seq = ++refreshSeq.current
    setPending(true)
    try {
      const results = await Promise.allSettled(COLLECTION_KEYS.map((key) => COLLECTIONS[key](d)))
      // A disaster switch or a newer refresh makes this response stale; never
      // apply it to the snapshot for another disaster.
      if (!isCurrentResponse(d, current.current, seq, refreshSeq.current)) return
      const next: Partial<Collections> = {}
      const errs: Errors = {}
      const arrived: Partial<LoadedSections> = {}
      COLLECTION_KEYS.forEach((k, i) => {
        const r = results[i]
        if (r.status === 'fulfilled') {
          ;(next as Record<string, unknown>)[k] = r.value
          arrived[k] = true
        } else {
          if (r.reason instanceof ApiError && r.reason.status === 401) return expire()
          errs[k] = r.reason instanceof Error ? r.reason.message : 'Unknown error'
        }
      })
      setData((prev) => ({ ...prev, ...next }))
      setErrors((prev) => ({
        ...Object.fromEntries(COLLECTION_KEYS.map((k) => [k, null])),
        disasters: prev.disasters,
        ...errs,
      }))
      // Keep the previous list marked as loaded when a later poll fails; callers
      // use the error alongside loadedSections to label that cached state stale.
      setLoadedSections((prev) => ({ ...prev, ...arrived }))
      // A completely failed poll did not sync anything, so the timestamp must
      // not move forward and imply fresh data.
      setLastSync((prev) => nextSyncTime(results, prev))
      setLoaded(true)
    } finally {
      // A newer poll owns the flag once it has started; an older one must not
      // clear it early.
      if (seq === refreshSeq.current) setPending(false)
    }
  }, [expire, loadDisasters, ready])

  useEffect(() => {
    if (!ready) return
    current.current = disasterId
    if (!disasterId) return
    try {
      localStorage.setItem('haven-disaster', disasterId)
    } catch {
      /* ignore */
    }
    // Invalidate in-flight requests and drop every piece of the previous
    // disaster's snapshot before the first poll for this one.
    refreshSeq.current += 1
    setData(EMPTY)
    setErrors((prev) => ({ disasters: prev.disasters }))
    setLastSync(null)
    setLoaded(false)
    setLoadedSections(NOT_LOADED)
    setPending(false)
    refresh()
    const t = setInterval(refresh, POLL_MS)
    return () => clearInterval(t)
  }, [disasterId, ready, refresh])

  // Run a mutation, then refresh everything so derived views stay consistent.
  const mutate = useCallback(
    async <T,>(fn: (client: LiveApi, disasterId: string) => Promise<T>): Promise<T> => {
      try {
        return await fn(api, current.current as string)
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) expire()
        throw e
      } finally {
        refresh()
      }
    },
    [refresh, expire],
  )

  const value = useMemo<DataContextValue>(() => {
    return {
      ...data,
      disasters,
      disasterId,
      disaster: disasters.find((d) => d.id === disasterId) || null,
      setDisasterId,
      errors,
      lastSync,
      loaded,
      loadedSections,
      pending,
      hurricanePhase: resolveHurricanePhase(data.hurricane, disasterId, loaded, errors.hurricane),
      refresh,
      mutate,
      resetDemo: async () => {
        if (!isDemoMode) return
        await resetDemoSession()
        await refresh()
      },
    }
  }, [data, disasters, disasterId, errors, lastSync, loaded, loadedSections, pending, refresh, mutate])

  return <DataContext.Provider value={value}>{children}</DataContext.Provider>
}

export const useData = () => {
  const context = useContext(DataContext)
  if (!context) throw new Error('useData must be used within a DataProvider')
  return context
}

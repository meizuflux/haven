import { ApiError, setToken, type LiveApi } from './live'
import { demoApi } from '../demo/client'

// The public demo is anonymous and browser-owned. Screens keep the same API surface they used with
// the live backend, but reads and writes now go through the versioned scenario store.
export const api = demoApi
export { setToken, ApiError }
export type { LiveApi }

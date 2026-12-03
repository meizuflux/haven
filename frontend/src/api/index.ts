import { ApiError, liveApi, setToken, type LiveApi } from './live'
import { demoApi } from '../demo/client'
import { isDemoMode } from '../demo/mode'

// Live authenticated API is the default. Public demo mode must be opted into explicitly via VITE_DEMO_MODE=1.
export const api: LiveApi = isDemoMode ? demoApi : liveApi
export { setToken, ApiError }
export type { LiveApi }

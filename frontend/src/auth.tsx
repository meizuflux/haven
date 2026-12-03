import { createContext, useCallback, useContext, type ReactNode } from 'react'
import type { User } from './api/types'
import { resetDemo } from './demo/store'

type AuthContextValue = {
  user: User | null
  /** The anonymous demo needs no sign-in; kept for provider compatibility. */
  ready: boolean
  error: string | null
  login: (email: string, password: string) => Promise<void>
  logout: () => Promise<void>
  expire: () => void
  /** Restore this browser profile to the starting scenario for both the operator and resident views. */
  resetDemo: () => Promise<void>
}

// The public demo has no account gate. Dashboard reads come from the read-only demo routes and all
// visitor changes stay in this browser profile, so there is no session or credential to hold.
const DEMO_OPERATOR: User = { id: 'demo-operator', role: 'operator', family_id: null }

const AuthContext = createContext<AuthContextValue | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const reset = useCallback(async () => {
    resetDemo()
  }, [])

  return (
    <AuthContext.Provider
      value={{
        user: DEMO_OPERATOR,
        ready: true,
        error: null,
        login: async () => {},
        logout: reset,
        expire: () => {},
        resetDemo: reset,
      }}
    >
      {children}
    </AuthContext.Provider>
  )
}

export const useAuth = () => {
  const context = useContext(AuthContext)
  if (!context) throw new Error('useAuth must be used within an AuthProvider')
  return context
}

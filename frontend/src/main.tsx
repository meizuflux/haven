import { StrictMode, Suspense, lazy } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { AuthProvider } from './auth'
import { isDemoMode } from './demo/mode'
import './styles.css'
import './demo.css'

// The landing/demo shell and the operator dashboard are separate apps; keep
// each in its own chunk so visiting one does not download the other.
const App = lazy(() => import('./App'))
const DashboardApp = lazy(() => import('./components/DashboardApp'))

function AppLoading() {
  return <div className="app-loading" role="status">Loading Haven…</div>
}

const root = document.getElementById('root')
if (!root) throw new Error('Root element not found')

// Live mode serves the authenticated operator dashboard at /. Explicit web demo mode (VITE_DEMO_MODE=1)
// serves the landing/shell at / and mounts the operator dashboard as its own document under /dashboard.
const DASHBOARD_BASE = '/dashboard'
const path = window.location.pathname
const isDashboardRoute = path === DASHBOARD_BASE || path.startsWith(`${DASHBOARD_BASE}/`)

createRoot(root).render(
  <StrictMode>
    <Suspense fallback={<AppLoading />}>
      {isDemoMode ? (
        <BrowserRouter basename={isDashboardRoute ? DASHBOARD_BASE : undefined}>
          {isDashboardRoute ? (
            <AuthProvider>
              <DashboardApp />
            </AuthProvider>
          ) : (
            <App />
          )}
        </BrowserRouter>
      ) : (
        <BrowserRouter>
          <AuthProvider>
            <DashboardApp />
          </AuthProvider>
        </BrowserRouter>
      )}
    </Suspense>
  </StrictMode>,
)

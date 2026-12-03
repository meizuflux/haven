import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { AuthProvider } from './auth'
import App from './App'
import DashboardApp from './components/DashboardApp'
import { isDemoMode } from './demo/mode'
import './styles.css'
import './demo.css'

const root = document.getElementById('root')
if (!root) throw new Error('Root element not found')

// Live mode serves the authenticated operator dashboard at /. Explicit web demo mode (VITE_DEMO_MODE=1)
// serves the landing/shell at / and mounts the operator dashboard as its own document under /dashboard.
const DASHBOARD_BASE = '/dashboard'
const path = window.location.pathname
const isDashboardRoute = path === DASHBOARD_BASE || path.startsWith(`${DASHBOARD_BASE}/`)

createRoot(root).render(
  <StrictMode>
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
  </StrictMode>,
)

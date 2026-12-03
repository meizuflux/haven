import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { AuthProvider } from './auth'
import App from './App'
import DashboardApp from './components/DashboardApp'
import './styles.css'
import './demo.css'

const root = document.getElementById('root')
if (!root) throw new Error('Root element not found')

// One build serves the public demo landing and the operator dashboard. The dashboard loads as its own
// document under /dashboard so its absolute links keep the /dashboard prefix and can be embedded.
const DASHBOARD_BASE = '/dashboard'
const path = window.location.pathname
const isDashboard = path === DASHBOARD_BASE || path.startsWith(`${DASHBOARD_BASE}/`)

createRoot(root).render(
  <StrictMode>
    <BrowserRouter basename={isDashboard ? DASHBOARD_BASE : undefined}>
      {isDashboard ? (
        <AuthProvider>
          <DashboardApp />
        </AuthProvider>
      ) : (
        <App />
      )}
    </BrowserRouter>
  </StrictMode>,
)

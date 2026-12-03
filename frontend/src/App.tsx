import { useEffect } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import DemoShell from './components/DemoShell'
import Landing from './pages/Landing'

// Paths from the dashboard-only build still work when someone follows an old link. The dashboard
// needs its own document so its basename (/dashboard) applies to every internal link.
function LegacyDashboardRedirect() {
  const location = useLocation()
  useEffect(() => {
    window.location.replace(`/dashboard${location.pathname}${location.search}${location.hash}`)
  }, [location])
  return (
    <div className="lp-redirect" role="status">
      Opening the dashboard…
    </div>
  )
}

// In development the Vite fallback serves this document for /resident too. In production the resident
// build owns that path; if a static host serves the root SPA for /resident without a trailing slash,
// normalize to /resident/ once before falling back to the missing-build message.
function ResidentBuildMissing() {
  const location = useLocation()
  const needsSlash = location.pathname === '/resident'
  useEffect(() => {
    if (needsSlash) {
      window.location.replace(`/resident/${location.search}${location.hash}`)
    }
  }, [needsSlash, location.search, location.hash])
  if (needsSlash) {
    return (
      <div className="lp-redirect" role="status">
        Opening the resident app…
      </div>
    )
  }
  return (
    <div className="lp-redirect">
      <div className="lp-missing">
        <img src="/haven-mark.svg" alt="" width="38" height="38" />
        <h1>The resident build is not mounted here.</h1>
        <p>The demo shell expects the Expo web build at <code>/resident/</code>. In development, set <code>VITE_RESIDENT_URL</code> while starting Vite, or open the shell after the resident build has been copied into place.</p>
        <a className="lp-btn lp-btn-primary" href="/demo/resident">Open the demo shell</a>
      </div>
    </div>
  )
}

export default function App() {
  return (
    <Routes>
      <Route index element={<Landing />} />
      <Route path="demo" element={<Navigate to="/demo/operator" replace />} />
      <Route path="demo/operator" element={<DemoShell view="operator" />} />
      <Route path="demo/resident" element={<DemoShell view="resident" />} />
      <Route path="demo/*" element={<Navigate to="/demo/operator" replace />} />
      <Route path="resident/*" element={<ResidentBuildMissing />} />
      <Route path="*" element={<LegacyDashboardRedirect />} />
    </Routes>
  )
}

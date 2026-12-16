import { lazy, useEffect } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'
import { useAuth } from '../auth'
import { DataProvider } from '../data'
import { isDemoMode } from '../demo/mode'
import Login from './Login'
import Layout from './Layout'

// Route-level chunks keep map/Leaflet code and heavy screens off the initial
// dashboard load. Layout's Suspense boundary catches these inside the shell.
const CommandCenter = lazy(() => import('../pages/CommandCenter'))
const Alerts = lazy(() => import('../pages/Alerts'))
const Families = lazy(() => import('../pages/Families'))
const FamilyDetail = lazy(() => import('../pages/FamilyDetail'))
const MapPage = lazy(() => import('../pages/MapPage'))
const Broadcasts = lazy(() => import('../pages/Broadcasts'))
const FamilyReports = lazy(() => import('../pages/FamilyReports'))
const Logistics = lazy(() => import('../pages/Logistics'))
const EvacuationPreview = lazy(() => import('../pages/EvacuationPreview'))

// The operator dashboard is its own app under /dashboard. The demo shell embeds it in an iframe so the
// dashboard's navigation never replaces the landing page or the view switcher.
export default function DashboardApp() {
  const { user } = useAuth()
  useEffect(() => {
    document.title = isDemoMode ? 'Haven Operations — Demo dashboard' : 'Haven Operations - Hurricane evacuation'
  }, [])
  if (!user) return <Login />
  return (
    <DataProvider>
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<CommandCenter />} />
          <Route path="evacuation-preview" element={<EvacuationPreview />} />
          <Route path="alerts" element={<Alerts />} />
          <Route path="families" element={<Families />} />
          <Route path="families/:id" element={<FamilyDetail />} />
          <Route path="map" element={<MapPage />} />
          <Route path="comms" element={<Navigate to="/comms/broadcasts" replace />} />
          <Route path="comms/broadcasts" element={<Broadcasts />} />
          <Route path="comms/reports" element={<FamilyReports />} />
          <Route path="logistics" element={<Navigate to="/logistics/needs" replace />} />
          <Route path="logistics/needs" element={<Logistics section="needs" />} />
          <Route path="logistics/dispatch" element={<Logistics section="dispatch" />} />
          <Route path="logistics/inventory" element={<Logistics section="inventory" />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </DataProvider>
  )
}

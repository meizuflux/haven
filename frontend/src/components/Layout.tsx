import { useEffect, useRef, useState } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigationType } from 'react-router-dom'
import {
  Bell, ChevronDown, CloudLightning, FileText, LayoutDashboard, LogOut, Map as MapIcon, Megaphone, Menu, PackageSearch, RefreshCw, RotateCcw, Route, Send, Truck, Users, Warehouse,
  type LucideIcon,
} from 'lucide-react'
import { useAuth } from '../auth'
import { useData } from '../data'
import { isDemoMode } from '../demo/mode'
import { DISASTER_TYPES } from '../lib/constants'
import { cap, timeAgo } from '../lib/format'
import { isOpenHelp } from '../lib/ops'
import { InitiateHurricaneDialog, ResetDemoDialog, ResetHurricaneDialog, useHurricanePhase } from './HurricaneDialogs'

type NavItem = { to: string; label: string; icon: LucideIcon; end?: boolean; count?: number; preview?: boolean }
type NavGroup = { group?: string; items: NavItem[] }
type HurricaneDialog = { kind: 'initiate' | 'reset'; disasterId: string | null }

const SECTION_LABEL: Record<string, string> = {
  shelters: 'Shelters',
  updates: 'Broadcasts',
  reports: 'Family reports',
  activity: 'Activity',
  alerts: 'Alerts',
  hurricane: 'Hurricane status',
  disasters: 'Incident list',
}
const SOURCE_COUNT = 6
const cleanError = (value: string | null) => (value ?? '').replace(/\.+$/, '')

function routeTitle(path: string) {
  if (path === '/') return 'Command center'
  if (path.startsWith('/alerts')) return 'Operational alerts'
  if (path.startsWith('/map')) return 'Operations map'
  if (path.startsWith('/families/')) return 'Family profile'
  if (path.startsWith('/families')) return 'Families'
  if (path.startsWith('/evacuation-preview')) return 'Evacuation preview'
  if (path.startsWith('/comms/broadcasts')) return 'Broadcasts'
  if (path.startsWith('/comms/reports')) return 'Family reports'
  if (path.startsWith('/logistics')) return 'Logistics preview'
  return 'Command center'
}

export default function Layout() {
  const { user, logout } = useAuth()
  const d = useData()
  const phase = useHurricanePhase()
  const location = useLocation()
  const navigationType = useNavigationType()
  const [dialog, setDialog] = useState<HurricaneDialog | null>(null)
  const [resetDemo, setResetDemo] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const main = useRef<HTMLElement>(null)
  const savedScroll = useRef(new Map<string, number>())
  // Track scroll on the event, before a route swap shrinks the pane and the
  // browser clamps its scrollTop to zero.
  const lastScroll = useRef(0)
  const previousKey = useRef(location.key)
  const previousPath = useRef<string | null>(null)
  const dialogSucceeded = useRef(false)
  // A confirmation opened for one disaster must not act on another after the
  // selection changes. Hide it immediately and drop it from state.
  const openDialog = dialog?.disasterId === d.disasterId ? dialog : null
  useEffect(() => {
    if (dialog && dialog.disasterId !== d.disasterId) setDialog(null)
  }, [d.disasterId, dialog])
  const hurricane = d.hurricane?.hurricane
  const helpOpen = d.reports.filter(isOpenHelp).length
  const nav: NavGroup[] = [
    { items: [
      { to: '/', label: 'Command center', icon: LayoutDashboard, end: true },
      { to: '/alerts', label: 'Alerts', icon: Bell, count: phase === 'active' ? (d.alerts?.total ?? 0) : 0 },
      { to: '/map', label: 'Operations map', icon: MapIcon },
      { to: '/families', label: 'Families', icon: Users },
      { to: '/evacuation-preview', label: 'Evacuation preview', icon: Route },
    ] },
    { group: 'Communications', items: [
      { to: '/comms/broadcasts', label: 'Broadcasts', icon: Megaphone },
      { to: '/comms/reports', label: 'Family reports', icon: FileText, count: helpOpen },
    ] },
    { group: 'Logistics', items: [
      { to: '/logistics/needs', label: 'Needs', icon: PackageSearch, preview: true },
      { to: '/logistics/dispatch', label: 'Dispatch', icon: Truck, preview: true },
      { to: '/logistics/inventory', label: 'Inventory', icon: Warehouse, preview: true },
    ] },
  ]
  const errs = Object.entries(d.errors).filter(([, v]) => v)
  const role = user?.role ?? 'operator'
  const failedSources = errs.filter(([key]) => key !== 'disasters').length
  const hasLoadedSource = (Object.keys(d.loadedSections) as (keyof typeof d.loadedSections)[]).some((key) => key !== 'hurricane' && d.loadedSections[key])
  const syncLabel = d.pending
    ? 'Refreshing…'
    : failedSources >= SOURCE_COUNT
      ? 'Sync failed'
      : failedSources > 0
        ? 'Partly synced'
        : d.lastSync
          ? `Synced ${timeAgo(d.lastSync)}`
          : 'Not synced'
  const syncNote = d.pending
    ? 'Checking all sources…'
    : failedSources === 0
      ? null
      : `${failedSources} of ${SOURCE_COUNT} sources failed; ${hasLoadedSource ? 'showing the last data received where available.' : 'failed sections have no data yet.'}`
  const statusLabel = phase === 'active'
    ? `${hurricane ? `${hurricane.name}, category ${hurricane.category}. ` : ''}Evacuation active`
    : phase === 'peace'
      ? 'All clear. No active hurricane'
      : phase === 'unavailable'
        ? 'Hurricane status unavailable'
        : 'Checking hurricane status'

  // A route change starts at its heading, except when a query-only change just
  // consumes a deep link (for example ?shelter=…). Back restores the saved list
  // position; forward navigation resets it.
  useEffect(() => {
    const el = main.current
    if (!el) return
    const onScroll = () => { lastScroll.current = el.scrollTop }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [])

  useEffect(() => {
    const el = main.current
    const initial = previousPath.current === null
    const samePath = previousPath.current === location.pathname
    const keyChanged = previousKey.current !== location.key
    if (el && keyChanged) {
      savedScroll.current.set(previousKey.current, lastScroll.current)
      if (!samePath) el.scrollTop = navigationType === 'POP' ? (savedScroll.current.get(location.key) ?? 0) : 0
    }
    if (!samePath) {
      // First load keeps the document's normal focus so the skip link is the
      // first Tab stop; later route changes orient at the new heading.
      if (!initial) {
        const target = el?.querySelector<HTMLElement>('h1') ?? el
        target?.focus({ preventScroll: true })
      }
      document.title = isDemoMode
        ? `${routeTitle(location.pathname)} · Haven Operations demo`
        : `${routeTitle(location.pathname)} · Haven Operations`
    }
    previousKey.current = location.key
    previousPath.current = location.pathname
  }, [location.key, location.pathname, navigationType])

  useEffect(() => { setMenuOpen(false) }, [location.pathname])
  useEffect(() => {
    if (!menuOpen) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenuOpen(false) }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [menuOpen])

  const closeDialog = (success = false) => {
    dialogSucceeded.current = success
    setDialog(null)
  }
  const dialogReturnFocus = () => {
    if (!dialogSucceeded.current) return null
    dialogSucceeded.current = false
    return document.querySelector<HTMLElement>('[data-hx-status]')
  }

  const navLink = ({ to, label, icon: Icon, end, count = 0, preview }: NavItem, onNavigate?: () => void) => (
    <NavLink key={to} to={to} end={end} onClick={onNavigate} className={({ isActive }) => (isActive ? 'active' : '')}>
      <Icon size={17} aria-hidden="true" />
      <span className="label">{label}</span>
      {preview && <span className="preview">Preview</span>}
      {count > 0 && <span className="count" aria-label={`${count} open`}>{count}</span>}
    </NavLink>
  )

  return (
    <div className="hx">
      <a className="hx-skip" href="#hx-main">Skip to main content</a>
      <aside className="hx-rail">
        <Link to="/" className="hx-brand" aria-label="Haven Operations dashboard">
          <img src="/haven-mark.svg" alt="" />
          <div><b>Haven</b><span>Operations</span></div>
        </Link>
        <button className="hx-menu-btn" aria-expanded={menuOpen} aria-controls="hx-mobile-nav" onClick={() => setMenuOpen((open) => !open)}>
          <Menu size={18} aria-hidden="true" /> Menu
        </button>
        <nav className="hx-nav" aria-label="Main">
          {nav.map((g, i) => (
            <div key={i} style={{ display: 'contents' }}>
              {g.group && <div className="hx-nav-group">{g.group}</div>}
              {g.items.map((item) => navLink(item))}
            </div>
          ))}
        </nav>
        <div className="hx-rail-foot">
          <div className="who">
            <span className="avatar" aria-hidden="true">{role.slice(0, 2).toUpperCase()}</span>
            <div><b>{isDemoMode ? 'Demo operator' : cap(role)}</b>{isDemoMode ? 'Anonymous demo' : 'Signed in'}</div>
          </div>
          {isDemoMode ? (
            <button className="btn btn-sm btn-block" onClick={() => setResetDemo(true)}>
              <RotateCcw size={13} /> Reset demo
            </button>
          ) : (
            <button className="btn btn-sm btn-block" onClick={logout}>
              <LogOut size={13} /> Sign out
            </button>
          )}
        </div>
        {menuOpen && (
          <div className="hx-mobile-nav" id="hx-mobile-nav">
            <nav aria-label="All destinations">
              {nav.map((g, i) => (
                <div key={i} className="hx-mobile-group">
                  <div className="hx-mobile-group-label">{g.group || 'Incident'}</div>
                  {g.items.map((item) => navLink(item, () => setMenuOpen(false)))}
                </div>
              ))}
            </nav>
            <div className="hx-mobile-foot">
              <span className="small muted">{isDemoMode ? 'Demo operator' : cap(role)}</span>
              {isDemoMode ? (
                <button className="btn btn-sm" onClick={() => { setMenuOpen(false); setResetDemo(true) }}><RotateCcw size={13} /> Reset demo</button>
              ) : (
                <button className="btn btn-sm" onClick={logout}><LogOut size={13} /> Sign out</button>
              )}
            </div>
          </div>
        )}
      </aside>

      <div className="hx-main">
        <header className="hx-top">
          <div className="hx-incident">
            <label htmlFor="hx-disaster" className="sr-only">Hurricane</label>
            <select id="hx-disaster" value={d.disasterId || ''} onChange={(e) => d.setDisasterId(e.target.value)}>
              {d.disasters.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
            <ChevronDown size={16} />
          </div>
          {d.disaster && d.disaster.type !== 'hurricane' && <span className="badge t-muted">{DISASTER_TYPES[d.disaster.type] || d.disaster.type}</span>}
          <div className="hx-status-slot" data-hx-status tabIndex={-1} aria-label={`Hurricane status: ${statusLabel}`}>
            {phase === 'peace' && <span className="hx-status is-peace"><i aria-hidden="true" />All clear<span className="sub"> · No active hurricane</span></span>}
            {phase === 'active' && (
              <span className="hx-status is-active" role="status">
                <i aria-hidden="true" />
                <span className="sub">{hurricane ? `${hurricane.name} · Cat ${hurricane.category} · ` : ''}</span>Evacuation active
              </span>
            )}
            {phase === 'unavailable' && (
              <span className="hx-status is-unavailable" role="status">
                <i aria-hidden="true" />Status unavailable<span className="sub"> · Hurricane status could not be loaded</span>
              </span>
            )}
            {!phase && (
              <span className="hx-status is-checking" role="status"><i aria-hidden="true" />Checking hurricane status…</span>
            )}
          </div>
          <span className="spacer" />
          <div className="hx-sync-group">
            <button
              className="hx-sync"
              onClick={() => d.refresh()}
              title={d.lastSync ? `Last successful dashboard response ${timeAgo(d.lastSync)}` : 'No successful dashboard response yet'}
              aria-label={d.pending
                ? 'Refreshing dashboard data'
                : `Refresh dashboard data. ${syncLabel}${failedSources ? `, ${failedSources} of ${SOURCE_COUNT} sources failed` : ''}`}
              aria-busy={d.pending}
            >
              <RefreshCw size={13} className={d.pending ? 'spin' : ''} />
              {syncLabel}
            </button>
            {syncNote && (
              <span
                className={`hx-sync-note${failedSources ? ' is-bad' : ''}`}
                role={failedSources ? 'status' : undefined}
                aria-live={failedSources ? 'polite' : undefined}
              >{syncNote}</span>
            )}
          </div>
          {phase === 'peace' && <button className="btn btn-danger" onClick={() => setDialog({ kind: 'initiate', disasterId: d.disasterId })}><CloudLightning size={14} /> Initiate hurricane</button>}
          {phase === 'active' && <button className="btn" onClick={() => setDialog({ kind: 'reset', disasterId: d.disasterId })}><RotateCcw size={14} /> End evacuation</button>}
          <Link className="btn btn-primary" to="/comms/broadcasts"><Send size={14} /> Send broadcast</Link>
        </header>
        {errs.length > 0 ? (
          <div className="hx-errors" role="alert">
            <strong>{failedSources === SOURCE_COUNT ? 'No source could be updated.' : 'Some sections could not be updated.'}</strong>{' '}
            {hasLoadedSource ? 'Existing data stays visible and is labelled stale.' : 'No section has returned data yet.'} {errs.map(([k, v]) => <span key={k}>{SECTION_LABEL[k] || k}: {cleanError(v)}. </span>)}
          </div>
        ) : <div />}
        <main className="hx-content" id="hx-main" ref={main} tabIndex={-1}><Outlet /></main>
      </div>
      <div id="hx-live" className="sr-only" role="status" aria-live="polite" />
      {openDialog?.kind === 'initiate' && <InitiateHurricaneDialog onClose={closeDialog} returnFocus={dialogReturnFocus} />}
      {openDialog?.kind === 'reset' && <ResetHurricaneDialog onClose={closeDialog} returnFocus={dialogReturnFocus} />}
      {resetDemo && <ResetDemoDialog onClose={() => setResetDemo(false)} />}
    </div>
  )
}

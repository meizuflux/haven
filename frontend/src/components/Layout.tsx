import { useEffect, useRef, useState } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigationType } from 'react-router-dom'
import {
  Bell, ChevronDown, CloudLightning, FileText, LayoutDashboard, LogOut, Map as MapIcon, Megaphone, Menu, RefreshCw, RotateCcw, Route, Send, Users,
  type LucideIcon,
} from 'lucide-react'
import { useAuth } from '../auth'
import { useData } from '../data'
import { isDemoMode } from '../demo/mode'
import { DISASTER_TYPES } from '../lib/constants'
import { cap, timeAgo } from '../lib/format'
import { NAV_GROUPS, type NavBadge, type NavIcon } from '../lib/nav'
import { isOpenHelp } from '../lib/ops'
import { InitiateHurricaneDialog, ResetHurricaneDialog, useHurricanePhase } from './HurricaneDialogs'

const NAV_ICONS: Record<NavIcon, LucideIcon> = {
  command: LayoutDashboard,
  alerts: Bell,
  map: MapIcon,
  families: Users,
  compare: Route,
  broadcasts: Megaphone,
  reports: FileText,
}

type NavItem = (typeof NAV_GROUPS)[number]['items'][number]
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

// The data provider reports per-source sync state on the integrated branch.
// Treat it as optional so the shell still renders where that provider is older.
type SyncState = { pending?: boolean; loadedSections?: Record<string, boolean> }

function routeTitle(path: string) {
  if (path === '/') return 'Command center'
  if (path.startsWith('/alerts')) return 'Operational alerts'
  if (path.startsWith('/map')) return 'Operations map'
  if (path.startsWith('/families/')) return 'Family profile'
  if (path.startsWith('/families')) return 'Families'
  if (path.startsWith('/evacuation-preview')) return 'Compare plans'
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
  const [menuOpen, setMenuOpen] = useState(false)
  const main = useRef<HTMLElement>(null)
  const menuButton = useRef<HTMLButtonElement>(null)
  const savedScroll = useRef(new Map<string, number>())
  // Track scroll on the event, before a route swap shrinks the pane and the
  // browser clamps its scrollTop to zero.
  const lastScroll = useRef(0)
  const previousKey = useRef(location.key)
  const previousPath = useRef<string | null>(null)
  // A confirmation opened for one disaster must not act on another after the
  // selection changes. Hide it immediately and drop it from state.
  const openDialog = dialog?.disasterId === d.disasterId ? dialog : null
  useEffect(() => {
    if (dialog && dialog.disasterId !== d.disasterId) setDialog(null)
  }, [d.disasterId, dialog])
  const hurricane = d.hurricane?.hurricane
  const helpOpen = d.reports.filter(isOpenHelp).length
  const badgeCount = (badge: NavBadge | undefined): number => {
    if (badge === 'alerts') return (phase === 'active' ? d.alerts?.total : 0) ?? 0
    if (badge === 'help') return helpOpen
    return 0
  }
  const errs = Object.entries(d.errors).filter(([, v]) => v)
  const role = user?.role ?? 'operator'
  const syncState = d as typeof d & SyncState
  const pending = syncState.pending ?? false
  const loadedSections = syncState.loadedSections ?? {}
  const sectionLoaded = (key: string) => loadedSections[key] === true
  const syncFailures = errs.filter(([key]) => key !== 'disasters')
  const failedSources = syncFailures.length
  const staleSources = syncFailures.filter(([key]) => sectionLoaded(key)).length
  const neverLoadedSources = failedSources - staleSources
  const syncLabel = pending
    ? 'Refreshing…'
    : failedSources === 0
      ? d.lastSync
        ? `Synced ${timeAgo(d.lastSync)}`
        : 'Not synced'
      : failedSources >= SOURCE_COUNT
        ? 'Sync failed'
        : 'Partly synced'
  const syncNote = pending
    ? 'Checking all sources…'
    : failedSources === 0
      ? null
      : `${failedSources} of ${SOURCE_COUNT} sources failed; ${
          neverLoadedSources === 0
            ? 'showing the last data received.'
            : staleSources === 0
              ? 'failed sections have no data yet.'
              : `${staleSources} stale, ${neverLoadedSources} never loaded.`
        }`
  const statusLabel = phase === 'active'
    ? `${hurricane ? `${hurricane.name}, category ${hurricane.category}. ` : ''}Evacuation active`
    : phase === 'peace'
      ? 'All clear. No active hurricane'
      : phase === 'unavailable'
        ? 'Hurricane status unavailable'
        : 'Checking hurricane status'
  const comparePlan = NAV_GROUPS.flatMap((group) => group.items).find((item) => item.to === '/evacuation-preview')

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
      // First load keeps the document's normal focus; later route changes
      // orient at the new heading, falling back to the scroll pane.
      if (!initial) {
        const heading = el?.querySelector<HTMLElement>('h1')
        const target = heading ?? el
        if (heading && !heading.hasAttribute('tabindex')) heading.tabIndex = -1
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
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      setMenuOpen(false)
      menuButton.current?.focus()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [menuOpen])

  const navLink = (item: NavItem, onNavigate?: () => void) => {
    const Icon = NAV_ICONS[item.icon]
    const count = badgeCount(item.badge)
    return (
      <NavLink key={item.to} to={item.to} end={item.end} onClick={onNavigate} className={({ isActive }) => (isActive ? 'active' : '')}>
        <Icon size={17} aria-hidden="true" />
        <span className="label">{item.label}</span>
        {count > 0 && <span className="count" aria-label={`${count} open`}>{count}</span>}
      </NavLink>
    )
  }

  return (
    <div className="hx">
      <aside className="hx-rail">
        <Link to="/" className="hx-brand" style={{ color: 'inherit' }}>
          <img src="/haven-mark.svg" alt="" />
          <div><b>Haven</b><span>Operations</span></div>
        </Link>
        {comparePlan && <Link className="hx-compare-link" to={comparePlan.to}>{comparePlan.label}</Link>}
        <button
          ref={menuButton}
          className="hx-menu-btn"
          aria-expanded={menuOpen}
          aria-controls="hx-mobile-nav"
          onClick={() => setMenuOpen((open) => !open)}
        >
          <Menu size={18} aria-hidden="true" /> Menu
        </button>
        <nav className="hx-nav" aria-label="Main">
          {NAV_GROUPS.map((group) => (
            <div className="hx-nav-section" key={group.label}>
              <div className="hx-nav-group">{group.label}</div>
              {group.items.map((item) => navLink(item))}
            </div>
          ))}
        </nav>
        <div className="hx-rail-foot">
          <div className="who">
            <span className="avatar" aria-hidden="true">{role.slice(0, 2).toUpperCase()}</span>
            <div><b>{isDemoMode ? 'Demo operator' : cap(role)}</b>{isDemoMode ? 'Anonymous demo' : 'Signed in'}</div>
          </div>
          {!isDemoMode && <button className="btn btn-sm btn-block" onClick={logout}><LogOut size={13} /> Sign out</button>}
        </div>
        {menuOpen && (
          <div className="hx-mobile-nav" id="hx-mobile-nav">
            <nav aria-label="All destinations">
              {NAV_GROUPS.map((group) => (
                <div key={group.label} className="hx-mobile-group">
                  <div className="hx-mobile-group-label">{group.label}</div>
                  {group.items.map((item) => navLink(item, () => setMenuOpen(false)))}
                </div>
              ))}
            </nav>
            <div className="hx-mobile-foot">
              <span className="small muted">{isDemoMode ? 'Demo operator' : cap(role)}</span>
              {!isDemoMode && <button className="btn btn-sm" onClick={logout}><LogOut size={13} /> Sign out</button>}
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
              aria-label={pending
                ? 'Refreshing dashboard data'
                : `Refresh dashboard data. ${syncLabel}${failedSources ? `, ${failedSources} of ${SOURCE_COUNT} sources failed` : ''}`}
              aria-busy={pending}
            >
              <RefreshCw size={13} className={pending ? 'spin' : ''} /><span className="hx-sync-label">{syncLabel}</span>
            </button>
            {syncNote && (
              <span
                className={`hx-sync-note${failedSources ? ' is-bad' : ''}`}
                role={failedSources ? 'status' : undefined}
                aria-live={failedSources ? 'polite' : undefined}
              >{syncNote}</span>
            )}
          </div>
          {phase === 'peace' && <button className="btn btn-danger" aria-label="Issue evacuation order" onClick={() => setDialog({ kind: 'initiate', disasterId: d.disasterId })}><CloudLightning size={14} /> Issue evacuation order</button>}
          {phase === 'active' && <button className="btn" aria-label="End evacuation" onClick={() => setDialog({ kind: 'reset', disasterId: d.disasterId })}><RotateCcw size={14} /> End evacuation</button>}
          <Link className="btn btn-primary" to="/comms/broadcasts"><Send size={14} /> Send broadcast</Link>
        </header>
        {errs.length > 0 ? (
          <div className="hx-errors" role="alert">
            <strong>{failedSources === 0 ? 'The incident list could not be updated.' : failedSources === SOURCE_COUNT ? 'No source could be updated.' : 'Some sections could not be updated.'}</strong>{' '}
            {errs.map(([key, value]) => {
              const state = key === 'disasters'
                ? ''
                : sectionLoaded(key)
                  ? ' Stale data shown.'
                  : ' No data loaded yet.'
              return <span key={key}>{SECTION_LABEL[key] || key}: {cleanError(value)}.{state} </span>
            })}
          </div>
        ) : <div />}
        <main className="hx-content" ref={main} tabIndex={-1}><Outlet /></main>
      </div>
      {openDialog?.kind === 'initiate' && <InitiateHurricaneDialog onClose={() => setDialog(null)} />}
      {openDialog?.kind === 'reset' && <ResetHurricaneDialog onClose={() => setDialog(null)} />}
    </div>
  )
}

import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ArrowLeft, ExternalLink, LayoutDashboard, RotateCcw, Smartphone } from 'lucide-react'
import { resetDemoSession } from '../api/live'

export type DemoView = 'operator' | 'resident'

const base = import.meta.env.BASE_URL.replace(/\/$/, '')
const join = (path: string) => `${base}${path}`

// Both apps are served from this origin in production. VITE_* overrides let the Vite dev server point
// at separately running builds without changing the shell.
const DASHBOARD_URL = (import.meta.env.VITE_DASHBOARD_URL as string | undefined) || join('/dashboard/')
const RESIDENT_URL = (import.meta.env.VITE_RESIDENT_URL as string | undefined) || join('/resident/')

const RESET_EVENT = 'haven:demo-reset'

const TABS: { view: DemoView; label: string; path: string }[] = [
  { view: 'operator', label: 'Operator dashboard', path: '/demo/operator' },
  { view: 'resident', label: 'Resident view', path: '/demo/resident' },
]

export default function DemoShell({ view }: { view: DemoView }) {
  const navigate = useNavigate()
  const dashboard = useRef<HTMLIFrameElement>(null)
  const resident = useRef<HTMLIFrameElement>(null)
  const tabRefs = useRef<Record<DemoView, HTMLButtonElement | null>>({ operator: null, resident: null })
  const modalRef = useRef<HTMLDivElement>(null)
  const restoreFocus = useRef<HTMLElement | null>(null)
  const [residentMounted, setResidentMounted] = useState(view === 'resident')
  const [dashboardReady, setDashboardReady] = useState(false)
  const [residentReady, setResidentReady] = useState(false)
  const [resetting, setResetting] = useState(false)
  const [resetError, setResetError] = useState<string | null>(null)
  const [confirmingReset, setConfirmingReset] = useState(false)

  useEffect(() => {
    if (view === 'resident') setResidentMounted(true)
    document.title = view === 'resident' ? 'Haven — Resident demo' : 'Haven — Operator demo'
  }, [view])

  const switchView = (next: DemoView) => {
    navigate(next === 'operator' ? '/demo/operator' : '/demo/resident')
    requestAnimationFrame(() => tabRefs.current[next]?.focus())
  }

  const onTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') nextIndex = (index + 1) % TABS.length
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') nextIndex = (index - 1 + TABS.length) % TABS.length
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = TABS.length - 1
    if (nextIndex == null) return
    event.preventDefault()
    const next = TABS[nextIndex].view
    navigate(TABS[nextIndex].path)
    requestAnimationFrame(() => tabRefs.current[next]?.focus())
  }

  useEffect(() => {
    if (!confirmingReset) {
      if (!resetting) {
        const target = restoreFocus.current
        restoreFocus.current = null
        if (target?.isConnected) requestAnimationFrame(() => target.focus())
      }
      return
    }
    const modal = modalRef.current
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setConfirmingReset(false)
        return
      }
      if (event.key === 'Tab' && modal) {
        const focusable = Array.from(
          modal.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'),
        ).filter((node) => !node.hasAttribute('disabled'))
        if (!focusable.length) return
        const first = focusable[0]
        const last = focusable[focusable.length - 1]
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault()
          last.focus()
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault()
          first.focus()
        }
      }
    }
    document.addEventListener('keydown', onKey)
    modal?.querySelector<HTMLElement>('.ds-modal-cancel, button')?.focus()
    return () => document.removeEventListener('keydown', onKey)
  }, [confirmingReset, resetting])

  const openReset = () => {
    restoreFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setResetError(null)
    setConfirmingReset(true)
  }

  const reset = useCallback(async () => {
    setConfirmingReset(false)
    setResetting(true)
    setResetError(null)
    const detail = { at: Date.now() }

    try {
      await resetDemoSession()
    } catch (error) {
      setResetError(error instanceof Error ? error.message : 'Could not reset the demo session.')
      setResetting(false)
      setConfirmingReset(true)
      return
    }

    // Notify both same-origin applications to reload their persisted session data.
    try {
      window.dispatchEvent(new CustomEvent(RESET_EVENT, { detail }))
    } catch {
      /* CustomEvent is always available in supported browsers */
    }
    for (const frame of [dashboard.current, resident.current]) {
      frame?.contentWindow?.postMessage({ type: RESET_EVENT, ...detail }, window.location.origin)
    }
    window.setTimeout(() => {
      for (const frame of [dashboard.current, resident.current]) {
        if (!frame) continue
        try {
          frame.contentWindow?.location.reload()
        } catch {
          // A dev build on another origin cannot be reloaded from here; resetting its URL reloads it.
          frame.src = frame.src
        }
      }
      window.setTimeout(() => setResetting(false), 450)
    }, 120)
  }, [])

  return (
    <div className="ds">
      <header className="ds-bar">
        <Link className="ds-brand" to="/" aria-label="Back to the Haven demo landing page">
          <img src="/haven-mark.svg" alt="" width="30" height="30" />
          <span><b>Haven</b><em>Evacuation planning demo</em></span>
        </Link>

        <div className="ds-switch" role="tablist" aria-label="Demo view">
          {TABS.map((tab, index) => {
            const selected = view === tab.view
            const Icon = tab.view === 'operator' ? LayoutDashboard : Smartphone
            return (
              <button
                key={tab.view}
                type="button"
                role="tab"
                id={`ds-tab-${tab.view}`}
                aria-selected={selected}
                aria-controls={`ds-panel-${tab.view}`}
                tabIndex={selected ? 0 : -1}
                className={selected ? 'on' : ''}
                ref={(node) => { tabRefs.current[tab.view] = node }}
                onKeyDown={(event) => onTabKeyDown(event, index)}
                onClick={() => switchView(tab.view)}
              >
                <Icon size={16} aria-hidden="true" />
                <span>{tab.label}</span>
              </button>
            )
          })}
        </div>

        <div className="ds-actions">
          <button
            className="ds-reset"
            type="button"
            onClick={openReset}
            disabled={resetting}
            aria-label={resetting ? 'Resetting demo' : 'Reset demo'}
          >
            <RotateCcw size={14} aria-hidden="true" /> <span>{resetting ? 'Resetting…' : 'Reset demo'}</span>
          </button>
          <Link className="ds-exit" to="/" aria-label="Exit demo">
            <ArrowLeft size={14} aria-hidden="true" /> <span>Exit</span>
          </Link>
        </div>
      </header>

      <main className={`ds-stage is-${view}`}>
        {resetError && !confirmingReset && (
          <p className="ds-alert" role="alert">{resetError}</p>
        )}
        <div
          className="ds-operator"
          id="ds-panel-operator"
          role="tabpanel"
          aria-labelledby="ds-tab-operator"
          hidden={view !== 'operator'}
        >
          <iframe
            ref={dashboard}
            title="Haven operator dashboard"
            src={DASHBOARD_URL}
            onLoad={() => setDashboardReady(true)}
          />
          {!dashboardReady && <div className="ds-loading" role="status">Loading the operator dashboard…</div>}
        </div>

        <div
          className="ds-resident"
          id="ds-panel-resident"
          role="tabpanel"
          aria-labelledby="ds-tab-resident"
          hidden={view !== 'resident'}
        >
          <section className="ds-resident-copy" aria-labelledby="ds-resident-title">
            <p className="ds-kicker"><span aria-hidden="true" /> Resident experience</p>
            <h1 id="ds-resident-title">The household view</h1>
            <p>
              This is the household view after the operator sends the evacuation order. The broadcast,
              assigned shelter, and preparation steps come from the same scenario as the dashboard.
            </p>
            <ul>
              <li>View the evacuation instruction and assigned destination.</li>
              <li>Switch views to compare plans and coordinate the response.</li>
            </ul>
            <Link className="ds-inline-link" to="/demo/operator">
              <LayoutDashboard size={15} aria-hidden="true" /> Back to the dashboard
            </Link>
          </section>

          <div className="ds-phone-wrap">
            <div className="ds-phone">
              <div className="ds-phone-chrome" aria-hidden="true">
                <span className="ds-dots"><i /><i /><i /></span>
                <em>Resident app</em>
                <span className="ds-phone-size">Household app</span>
              </div>
              <div className="ds-phone-screen">
                {residentMounted ? (
                  <iframe
                    ref={resident}
                    title="Haven resident app at phone width"
                    src={RESIDENT_URL}
                    onLoad={() => setResidentReady(true)}
                  />
                ) : null}
                {!residentReady && <div className="ds-loading" role="status">Loading the resident app…</div>}
              </div>
            </div>
            <p className="ds-phone-note">
              <span>The household view after an operator publishes the evacuation order.</span>
              <a href={RESIDENT_URL} target="_blank" rel="noreferrer">Open in a new tab <ExternalLink size={12} aria-hidden="true" /></a>
            </p>
          </div>
        </div>
      </main>

      {confirmingReset && (
        <div className="ds-modal-back" onMouseDown={(e) => e.target === e.currentTarget && setConfirmingReset(false)}>
          <div className="ds-modal" role="dialog" aria-modal="true" aria-labelledby="ds-reset-title" aria-describedby="ds-reset-body" ref={modalRef} tabIndex={-1}>
            <h2 id="ds-reset-title">Restart the demo?</h2>
            <p id="ds-reset-body">This restores your temporary demo copy on the server and returns both views to the starting scenario. Other browser profiles are not affected.</p>
            {resetError && <p className="notice notice-error" role="alert">{resetError}</p>}
            <div className="ds-modal-actions">
              <button className="ds-modal-cancel" type="button" onClick={() => setConfirmingReset(false)}>Cancel</button>
              <button className="ds-modal-confirm" type="button" onClick={reset}><RotateCcw size={14} aria-hidden="true" /> Restart demo</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

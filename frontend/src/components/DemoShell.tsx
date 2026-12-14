import { useCallback, useEffect, useRef, useState } from 'react'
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

export default function DemoShell({ view }: { view: DemoView }) {
  const navigate = useNavigate()
  const dashboard = useRef<HTMLIFrameElement>(null)
  const resident = useRef<HTMLIFrameElement>(null)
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

  useEffect(() => {
    if (!confirmingReset) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setConfirmingReset(false)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [confirmingReset])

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
          <button
            type="button"
            role="tab"
            aria-selected={view === 'operator'}
            className={view === 'operator' ? 'on' : ''}
            onClick={() => navigate('/demo/operator')}
          >
            <LayoutDashboard size={16} aria-hidden="true" />
            <span>Operator dashboard</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === 'resident'}
            className={view === 'resident' ? 'on' : ''}
            onClick={() => navigate('/demo/resident')}
          >
            <Smartphone size={16} aria-hidden="true" />
            <span>Resident view</span>
          </button>
        </div>

        <div className="ds-actions">
          <button className="ds-reset" type="button" onClick={() => { setResetError(null); setConfirmingReset(true) }} disabled={resetting}>
            <RotateCcw size={14} aria-hidden="true" /> {resetting ? 'Resetting…' : 'Reset demo'}
          </button>
          <Link className="ds-exit" to="/">
            <ArrowLeft size={14} aria-hidden="true" /> <span>Exit</span>
          </Link>
        </div>
      </header>

      <main className={`ds-stage is-${view}`}>
        <div className="ds-operator" hidden={view !== 'operator'}>
          <iframe
            ref={dashboard}
            title="Haven operator dashboard"
            src={DASHBOARD_URL}
            onLoad={() => setDashboardReady(true)}
          />
          {!dashboardReady && <div className="ds-loading" role="status">Loading the operator dashboard…</div>}
        </div>

        <div className="ds-resident" hidden={view !== 'resident'}>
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
          <div className="ds-modal" role="dialog" aria-modal="true" aria-labelledby="ds-reset-title" aria-describedby="ds-reset-body">
            <h2 id="ds-reset-title">Restart the demo?</h2>
            <p id="ds-reset-body">This restores your temporary demo copy on the server and returns both views to the starting scenario. Other browser profiles are not affected.</p>
            {resetError && <p className="notice notice-error" role="alert">{resetError}</p>}
            <div className="ds-modal-actions">
              <button className="ds-modal-cancel" type="button" autoFocus onClick={() => setConfirmingReset(false)}>Cancel</button>
              <button className="ds-modal-confirm" type="button" onClick={reset}><RotateCcw size={14} aria-hidden="true" /> Restart demo</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

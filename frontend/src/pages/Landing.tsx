import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  ArrowRight, Check, CloudLightning, Code2, MapPinned, Route, Scale, ShieldCheck, Users,
} from 'lucide-react'
import type { EvacuationPreview } from '../api/types'
import { formatDelta, formatKm, loadSeededPreview, summarizePreview, travelTradeoff } from '../lib/landing'

const REPO = 'https://github.com/meizuflux/haven'

type PreviewState =
  | { status: 'loading' }
  | { status: 'ready'; preview: EvacuationPreview; scenario: string; area: string }
  | { status: 'error' }

export default function Landing() {
  const [state, setState] = useState<PreviewState>({ status: 'loading' })

  useEffect(() => {
    document.title = 'Haven — Evacuation planning'
    const controller = new AbortController()
    let active = true
    loadSeededPreview((path, init) => fetch(path, init), controller.signal)
      .then(({ preview, scenario, area }) => {
        if (active) setState({ status: 'ready', preview, scenario, area })
      })
      .catch(() => { if (active) setState({ status: 'error' }) })
    return () => { active = false; controller.abort() }
  }, [])

  const preview = state.status === 'ready' ? state.preview : null
  const summary = preview ? summarizePreview(preview) : null
  const tradeoff = summary
    ? travelTradeoff({
      nearestKm: summary.meanNearestKm,
      havenKm: summary.meanHavenKm,
      nearestUnmet: summary.unmetNearest,
      havenUnmet: summary.unmetHaven,
      nearestOverCapacity: summary.overCapacityNearest,
      havenOverCapacity: summary.overCapacityHaven,
      requiresInterventionNearest: summary.requiresInterventionNearest,
      requiresInterventionHaven: summary.requiresInterventionHaven,
    })
    : null

  return (
    <div className="lp">
      <a className="lp-skip" href="#main">Skip to content</a>
      <header className="lp-header">
        <Link className="lp-brand" to="/" aria-label="Haven home">
          <img src="/haven-mark.svg" alt="" width="34" height="34" />
          <span><b>Haven</b><em>Evacuation planning</em></span>
        </Link>
        <nav className="lp-nav" aria-label="Main">
          <a href={REPO} target="_blank" rel="noreferrer" aria-label="Project on GitHub">
            <Code2 size={16} aria-hidden="true" /><span>Project</span>
          </a>
        </nav>
      </header>

      <main id="main" tabIndex={-1}>
        <section className="lp-hero" aria-labelledby="lp-title">
          <div className="lp-copy">
            <p className="lp-eyebrow"><span aria-hidden="true" /> Hurricane evacuation planning</p>
            <h1 id="lp-title">The nearest shelter can still be the wrong shelter.</h1>
            <p className="lp-lede">
              Haven builds a needs-aware shelter assignment and compares it with a nearest-shelter
              baseline, including where needs or capacity still fall short.
            </p>
            <div className="lp-actions">
              <Link className="lp-btn lp-btn-primary" to="/demo/operator">
                Try Haven <ArrowRight size={17} aria-hidden="true" />
              </Link>
              <a className="lp-btn" href="#how-it-works">
                <Route size={16} aria-hidden="true" /> How it works
              </a>
            </div>
            <ul className="lp-facts" aria-label="About the demonstration">
              <li><Check size={14} aria-hidden="true" /> No sign-in</li>
              <li><Check size={14} aria-hidden="true" /> Synthetic scenario</li>
              <li><Check size={14} aria-hidden="true" /> Simulated assignments</li>
            </ul>
          </div>

          <div className="lp-visual" aria-busy={state.status === 'loading'}>
            <div className="lp-window" role="group" aria-label="Seeded evacuation plan comparison">
              <div className="lp-window-bar">
                <span className="lp-dots" aria-hidden="true"><i /><i /><i /></span>
                <em>Haven · Plan comparison</em>
                <span className="lp-window-live"><i aria-hidden="true" /> Seeded preview</span>
              </div>
              <div className="lp-window-body">
                <div className="lp-window-head">
                  <div>
                    <span>Featured scenario</span>
                    <b>{state.status === 'ready'
                      ? state.scenario
                      : state.status === 'error' ? 'Preview unavailable' : 'Seeded scenario'}</b>
                    {state.status === 'ready' && <small>{state.area.replace(state.scenario, '').replace(/^[,\s]+/, '')}</small>}
                  </div>
                  <span className="lp-live">{state.status === 'error' ? 'Unavailable' : 'Synthetic'}</span>
                </div>

                <div className="lp-metrics">
                  <div><b>{summary ? summary.households.toLocaleString() : '—'}</b><span>households</span></div>
                  <div><b>{summary ? summary.people.toLocaleString() : '—'}</b><span>people</span></div>
                  <div><b>{summary ? summary.shelters.toLocaleString() : '—'}</b><span>shelters</span></div>
                </div>

                <div className="lp-compare">
                  <div className="lp-compare-head"><span>Nearest shelter → Haven</span><span>Seeded comparison</span></div>
                  <div className="lp-data-row">
                    <span>Household compatibility mismatches</span>
                    <b>{summary ? `${summary.unmetNearest.toLocaleString()} → ${summary.unmetHaven.toLocaleString()}` : '—'}</b>
                  </div>
                  <div className="lp-data-row">
                    <span>Placements requiring intervention</span>
                    <b>{summary
                      ? summary.requiresInterventionNearest == null || summary.requiresInterventionHaven == null
                        ? 'Unknown'
                        : `${summary.requiresInterventionNearest.toLocaleString()} → ${summary.requiresInterventionHaven.toLocaleString()}`
                      : '—'}</b>
                  </div>
                  <div className="lp-data-row">
                    <span>Quantified resource deficits (Haven, units not households)</span>
                    <b>{summary ? summary.deficitsHaven : '—'}</b>
                  </div>
                  <div className="lp-data-row">
                    <span>People over shelter capacity</span>
                    <b>{summary ? `${summary.overCapacityNearest.toLocaleString()} → ${summary.overCapacityHaven.toLocaleString()}` : '—'}</b>
                  </div>
                  <div className="lp-data-row">
                    <span>Mean simulated straight-line travel</span>
                    <b>{summary ? `${formatKm(summary.meanNearestKm)} → ${formatKm(summary.meanHavenKm)}` : '—'}</b>
                  </div>
                  <div className="lp-data-row">
                    <span>Travel change</span>
                    <b className={summary?.travelDeltaKm == null || Math.abs(summary.travelDeltaKm) < 0.05
                      ? undefined
                      : summary.travelDeltaKm > 0 ? 'is-up' : 'is-down'}>
                      {summary ? formatDelta(summary.travelDeltaKm) : '—'}
                    </b>
                  </div>
                  <p className="lp-tradeoff">
                    {state.status === 'error' ? <ShieldCheck size={14} aria-hidden="true" /> : <Scale size={14} aria-hidden="true" />}
                    <span aria-live="polite" role={state.status === 'error' ? 'alert' : undefined}>
                      {state.status === 'loading'
                        ? 'Loading the seeded comparison…'
                        : tradeoff ?? 'The seeded comparison is unavailable. Open the demo to review both plans.'}
                    </span>
                  </p>
                </div>

                <div className="lp-window-foot">
                  <span><Users size={14} aria-hidden="true" /> Household-level assignments</span>
                  <span><MapPinned size={14} aria-hidden="true" /> Straight-line distance, not routes</span>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section className="lp-steps" id="how-it-works" aria-labelledby="lp-steps-title">
          <div className="lp-steps-head">
            <p className="lp-eyebrow"><span aria-hidden="true" /> Planning and response</p>
            <h2 id="lp-steps-title">Compare the plans. Issue one order. Follow the household.</h2>
          </div>
          <ol>
            <li>
              <span className="lp-step-n">01</span>
              <Scale size={20} aria-hidden="true" />
              <h3>Compare plans</h3>
              <p>Review household compatibility mismatches, placement outcomes, capacity overflow, and the travel trade-off between nearest-shelter and needs-aware assignments.</p>
            </li>
            <li>
              <span className="lp-step-n">02</span>
              <CloudLightning size={20} aria-hidden="true" />
              <h3>Issue one order</h3>
              <p>Publish the active evacuation order once, with the broadcast it triggers made explicit before you confirm.</p>
            </li>
            <li>
              <span className="lp-step-n">03</span>
              <Users size={20} aria-hidden="true" />
              <h3>Follow the household</h3>
              <p>Switch to the resident view to see the published instruction, assigned destination, and preparation steps.</p>
            </li>
          </ol>
          <p className="lp-steps-note">
            All figures describe one synthetic scenario. Travel distances are straight-line estimates, not road
            routes, and assignments are simulations, not confirmed arrivals.
          </p>
        </section>
      </main>

      <footer className="lp-footer">
        <div>
          <Link className="lp-footer-brand" to="/"><img src="/haven-mark.svg" alt="" width="24" height="24" /><b>Haven</b></Link>
          <span>Disaster response coordination for government operations teams.</span>
        </div>
        <div className="lp-footer-links">
          <a href={REPO} target="_blank" rel="noreferrer">Source on GitHub <ArrowRight size={13} aria-hidden="true" /></a>
          <p>A demonstration, not emergency dispatch. In immediate danger, call 911.</p>
        </div>
      </footer>
    </div>
  )
}

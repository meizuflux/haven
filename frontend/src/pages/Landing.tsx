import { useEffect } from 'react'
import { Link } from 'react-router-dom'
import {
  ArrowRight,
  Check,
  CloudLightning,
  Code2,
  MapPin,
  Monitor,
  Radio,
  Route,
  ShieldCheck,
  Smartphone,
  Users,
} from 'lucide-react'

const REPO = 'https://github.com/meizuflux/haven'

export default function Landing() {
  useEffect(() => {
    document.title = 'Haven — Hurricane evacuation demo'
  }, [])

  return (
    <div className="lp">
      <a className="lp-skip" href="#main">Skip to content</a>

      <header className="lp-header">
        <Link className="lp-brand" to="/" aria-label="Haven demo home">
          <img src="/haven-mark.svg" alt="" width="34" height="34" />
          <span><b>Haven</b><em>Disaster response demo</em></span>
        </Link>
        <nav className="lp-nav" aria-label="Demo">
          <a href={REPO} target="_blank" rel="noreferrer"><Code2 size={16} aria-hidden="true" /> Project</a>
          <Link className="lp-nav-cta" to="/demo/operator">Open demo <ArrowRight size={15} aria-hidden="true" /></Link>
        </nav>
      </header>

      <main id="main">
        <section className="lp-hero">
          <div className="lp-copy">
            <p className="lp-eyebrow"><span aria-hidden="true" /> Hurricane evacuation walkthrough</p>
            <h1>One order.<br />A plan every household can follow.</h1>
            <p className="lp-lede">
              Haven is a disaster-response coordination tool that compares evacuation plans, lets an
              operator issue one order, and shows each household where to go.
            </p>
            <div className="lp-actions">
              <Link className="lp-btn lp-btn-primary" to="/demo/operator">
                Start the walkthrough <ArrowRight size={17} aria-hidden="true" />
              </Link>
              <Link className="lp-btn" to="/demo/resident">
                <Smartphone size={16} aria-hidden="true" /> Resident view
              </Link>
            </div>
            <ul className="lp-facts" aria-label="Demo details">
              <li><Check size={14} aria-hidden="true" /> No sign-in</li>
              <li><Check size={14} aria-hidden="true" /> Synthetic data</li>
              <li><Check size={14} aria-hidden="true" /> One browser tab</li>
            </ul>
          </div>

          <div className="lp-visual" role="img" aria-label="Preview of the operator dashboard and the resident phone view at phone width">
            <div className="lp-orbit lp-orbit-a" aria-hidden="true" />
            <div className="lp-orbit lp-orbit-b" aria-hidden="true" />

            <div className="lp-window">
              <div className="lp-window-bar">
                <span className="lp-dots" aria-hidden="true"><i /><i /><i /></span>
                <em>Haven Operations</em>
                <span className="lp-window-live"><i aria-hidden="true" /> Live</span>
              </div>
              <div className="lp-window-body">
                <div className="lp-window-head">
                  <div>
                    <span>Hurricane briefing</span>
                    <b>Golden Gate Estates, Naples</b>
                  </div>
                  <span className="lp-live">Evacuation active</span>
                </div>

                <div className="lp-metrics">
                  <div><b>1,000</b><span>households</span></div>
                  <div><b>9</b><span>shelters</span></div>
                  <div><b>Every need</b><span>covered by Haven</span></div>
                </div>

                <div className="lp-compare">
                  <div className="lp-compare-head"><span>Routing comparison</span><span>Unmet needs</span></div>
                  <div className="lp-row">
                    <span>Nearest shelter</span>
                    <span className="lp-track"><i className="is-muted" style={{ width: '78%' }} /></span>
                  </div>
                  <div className="lp-row">
                    <span>Haven personalized</span>
                    <span className="lp-track"><i style={{ width: '14%' }} /></span>
                  </div>
                  <p><ShieldCheck size={14} aria-hidden="true" /> The comparison keeps capacity and travel visible beside the gain.</p>
                </div>

                <div className="lp-window-foot">
                  <span><Users size={14} aria-hidden="true" /> Households matched</span>
                  <span><Radio size={14} aria-hidden="true" /> Broadcast ready</span>
                  <span><Route size={14} aria-hidden="true" /> Shelter assigned</span>
                </div>
              </div>
            </div>

            <div className="lp-phone" aria-hidden="true">
              <div className="lp-phone-bar"><span /><em>Haven</em><i /></div>
              <div className="lp-phone-body">
                <span className="lp-phone-kicker">Official instruction</span>
                <b className="lp-phone-title">Evacuate now</b>
                <p>Follow the broadcast and go to your assigned shelter.</p>
                <div className="lp-phone-card">
                  <MapPin size={18} />
                  <div>
                    <span>Your shelter</span>
                    <b>Palmetto Ridge / Corkscrew School Hub</b>
                    <small>Every need supported · space reported</small>
                  </div>
                </div>
                <div className="lp-phone-next"><span>Next</span><b>Prepare to leave</b><i /></div>
              </div>
              <div className="lp-phone-tabs">
                <span className="on"><Route size={15} /> Plan</span>
                <span><Check size={15} /> Prepare</span>
                <span><Radio size={15} /> Updates</span>
              </div>
            </div>

            <div className="lp-float lp-float-operator"><Monitor size={16} aria-hidden="true" /><span><b>Operator dashboard</b><small>Compare, order, broadcast</small></span></div>
            <div className="lp-float lp-float-resident"><Smartphone size={16} aria-hidden="true" /><span><b>Resident view</b><small>Same state, phone width</small></span></div>
          </div>
        </section>

        <section className="lp-steps" aria-labelledby="lp-steps-title">
          <div className="lp-steps-head">
            <p className="lp-eyebrow"><span aria-hidden="true" /> The walkthrough</p>
            <h2 id="lp-steps-title">From regional comparison to one household’s next step.</h2>
          </div>
          <ol>
            <li>
              <span className="lp-step-n">01</span>
              <CloudLightning size={20} aria-hidden="true" />
              <h3>Compare the plans</h3>
              <p>Run the same 1,000 households through nearest-shelter and Haven routing, then open the map to see who is affected.</p>
            </li>
            <li>
              <span className="lp-step-n">02</span>
              <Radio size={20} aria-hidden="true" />
              <h3>Issue the order</h3>
              <p>Initiate the hurricane, review the broadcast, and send the evacuation order to the households in the scenario.</p>
            </li>
            <li>
              <span className="lp-step-n">03</span>
              <Smartphone size={20} aria-hidden="true" />
              <h3>Follow it on a phone</h3>
              <p>Switch to the resident view at phone width to see the broadcast, the assigned shelter, and the preparation steps.</p>
            </li>
          </ol>
          <p className="lp-steps-note">
            Progress stays in this browser. Refresh or switch views without losing the scenario; reset restores the
            starting conditions. All households and shelters are fictional.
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

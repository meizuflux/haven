import { useEffect } from 'react'
import { Link } from 'react-router-dom'

const REPO = 'https://github.com/meizuflux/haven'

export default function Landing() {
  useEffect(() => {
    document.title = 'Haven — Hurricane evacuation demo'
  }, [])

  return (
    <div className="lp">
      <a className="lp-skip" href="#main">Skip to content</a>

      <div className="lp-shell">
        <header className="lp-header">
          <Link className="lp-brand" to="/" aria-label="Haven demo home">
            <img src="/haven-mark.svg" alt="" width="28" height="28" />
            <span>Haven</span>
          </Link>
          <a className="lp-source" href={REPO} target="_blank" rel="noreferrer">Source on GitHub</a>
        </header>

        <main id="main" tabIndex={-1}>
          <section className="lp-intro" aria-labelledby="lp-title">
            <h1 id="lp-title">Hurricane evacuation demo</h1>
            <p className="lp-lede">
              Haven began as a hackathon project. Try the demo with synthetic data and no sign-in.
            </p>
            <div className="lp-actions">
              <Link className="lp-primary" to="/demo/operator">Open dashboard demo</Link>
              <Link className="lp-secondary" to="/demo/resident">Resident view</Link>
            </div>
          </section>

          <section className="lp-workflow" aria-labelledby="lp-workflow-title">
            <h2 id="lp-workflow-title">How it works</h2>
            <dl className="lp-workflow-list">
              <div className="lp-workflow-row">
                <dt>Operator</dt>
                <dd>
                  Compare nearest-shelter routing with Haven’s plan by unmet needs, shelter capacity,
                  and travel distance. Then issue an evacuation order.
                </dd>
              </div>
              <div className="lp-workflow-row">
                <dt>Household</dt>
                <dd>
                  Receive the order and see your assigned shelter and how to prepare.
                </dd>
              </div>
            </dl>
          </section>
        </main>
      </div>
    </div>
  )
}

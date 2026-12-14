import { useId, useState } from 'react'
import {
  diagnosticsColumns,
  formatSeconds,
  solverStatusLabel,
  solverStatusTone,
  type SolverDiagnostics,
} from '../lib/allocation'

// Collapsed solver evidence for the currently displayed Haven plan. Fields the
// solver did not report are omitted rather than filled with placeholder values.
export default function SolverDiagnosticsPanel({ diagnostics }: { diagnostics?: SolverDiagnostics | null }) {
  const [open, setOpen] = useState(false)
  const bodyId = useId()
  if (!diagnostics) return null

  const stages = Array.isArray(diagnostics.stages) ? diagnostics.stages : []
  const columns = diagnosticsColumns(stages)
  const profile = diagnostics.profile?.trim()
  const status = diagnostics.status?.trim()
  const elapsed = diagnostics.elapsed_seconds
  if (!profile && !status && !Number.isFinite(elapsed) && stages.length === 0) return null

  return (
    <section className="hx-diag" aria-label="Solver details">
      <button
        type="button"
        className="hx-linkbtn hx-diag-toggle"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((value) => !value)}
      >
        Solver details <span aria-hidden="true">{open ? '−' : '+'}</span>
      </button>
      {open && (
        <div id={bodyId} className="hx-diag-body">
          <dl className="hx-diag-facts">
            {profile && (
              <>
                <dt>Profile</dt>
                <dd className="mono">{profile}</dd>
              </>
            )}
            {status && (
              <>
                <dt>Status</dt>
                <dd><span className={`badge ${solverStatusTone(status)}`}>{solverStatusLabel(status)}</span></dd>
              </>
            )}
            {Number.isFinite(elapsed) && (
              <>
                <dt>Runtime</dt>
                <dd>{formatSeconds(elapsed)}</dd>
              </>
            )}
          </dl>
          {stages.length > 0 && (
            <div className="hx-table-wrap">
              <table className="hx-table hx-diag-table">
                <caption className="sr-only">Solver stages for the displayed Haven plan</caption>
                <thead>
                  <tr>
                    <th scope="col">Objective</th>
                    <th scope="col">Status</th>
                    {columns.value && <th scope="col" className="num">Value</th>}
                    {columns.bound && <th scope="col" className="num">Bound</th>}
                  </tr>
                </thead>
                <tbody>
                  {stages.map((stage, index) => (
                    <tr key={`${stage.objective}-${index}`}>
                      <th scope="row" className="mono">{stage.objective}</th>
                      <td>{solverStatusLabel(stage.status)}</td>
                      {columns.value && <td className="num">{stage.value ?? <span className="sr-only">Not reported</span>}</td>}
                      {columns.bound && <td className="num">{stage.bound ?? <span className="sr-only">Not reported</span>}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="small muted">Reported by the solver for the Haven plan. Nearest-shelter figures come from the comparison baseline.</p>
        </div>
      )}
    </section>
  )
}

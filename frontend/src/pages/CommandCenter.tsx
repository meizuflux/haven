import { useEffect, useMemo, useRef, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle, ArrowRight, RefreshCw } from 'lucide-react'
import type { EvacuationMetrics } from '../api/types'
import { useData } from '../data'
import { cap, fullTime, timeAgo } from '../lib/format'
import { SEV_TONE, isOpenHelp, needsAction } from '../lib/ops'
import { REQUIREMENTS, REQ_LABEL, km, useEvacuationPreview } from '../lib/evac'
import ReportActions from '../components/ReportActions'
import { Empty } from '../components/ui'
import { useHurricanePhase } from '../components/HurricaneDialogs'

const REF_LINK: Record<string, (id: string) => string> = {
  shelter: (id) => `/map?shelter=${encodeURIComponent(id)}`,
  update: () => '/comms/broadcasts',
  report: (id) => `/map?report=${encodeURIComponent(id)}`,
  family: (id) => `/families/${encodeURIComponent(id)}`,
}

const n = (v: number) => v.toLocaleString()
const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0)
const cleanError = (value: string) => value.replace(/\.+$/, '')

// The status center: no map (that lives on Operations map), just headline figures and charts. The
// header shows the hurricane status. Peace shows readiness; an active hurricane leads with response work.
export default function CommandCenter() {
  const d = useData()
  const phase = useHurricanePhase()
  const active = phase === 'active'
  const peace = phase === 'peace'
  const unavailable = phase === 'unavailable'
  const { preview, error, reload } = useEvacuationPreview(d.disasterId)

  // Refresh the charts when the phase flips or a shelter's capacity changes, not on every poll.
  const shelterKey = d.shelters.map((s) => `${s.id}:${s.status}:${s.capacity.total_people}:${s.capacity.available_people}`).join('|')
  const seen = useRef<string | null>(null)
  useEffect(() => {
    const key = `${phase}|${shelterKey}`
    if (seen.current !== null && seen.current !== key && phase) reload()
    if (phase) seen.current = key
  }, [phase, shelterKey, reload])

  const m = preview?.personalized
  const helpOpen = d.reports.filter(isOpenHelp).length
  const queue = useMemo(() => needsAction(d.alerts, d.reports), [d.alerts, d.reports])
  const recent = [...d.updates].sort((a, b) => (b.published_at || '').localeCompare(a.published_at || '')).slice(0, 4)
  const shelterName = (id: string) => d.shelters.find((s) => s.id === id)?.name ?? 'one shelter'
  const openShelters = d.shelters.filter((s) => s.status !== 'closed')
  const openCapacity = openShelters.reduce((t, s) => t + s.capacity.total_people, 0)
  const loadTitle = active ? 'Assigned shelter load' : peace ? 'Planned shelter load' : 'Shelter load'
  const loadSub = active
    ? 'People assigned to each shelter by the plan, against its capacity'
    : peace
      ? 'Where households would go if an evacuation were ordered now'
      : 'Last known plan load while hurricane status is unavailable'

  // Assignment truth comes from the preview's own shelter rows: the aggregate
  // `people` field includes unassigned households, so it cannot answer "assigned".
  const assignedHouseholds = m ? Math.max(0, m.households - m.unassigned_households) : 0
  const supportedHouseholds = m ? Math.max(0, assignedHouseholds - m.unmet_households) : 0
  const assignedPeople = m ? m.shelters.reduce((total, s) => total + s.people, 0) : 0
  const plannedCapacity = m ? m.shelters.reduce((total, s) => total + s.total_people, 0) : 0
  const assignedShelters = m ? m.shelters.filter((s) => s.people > 0).length : 0
  const zeroHouseholds = !!m && m.households === 0
  const assignedTone = m && m.unassigned_households > 0 ? 'bad' : undefined
  const plansTone = m && (m.unassigned_households > 0 || m.unmet_households > 0) ? 'bad' : 'good'

  const alertsOk = d.loadedSections.alerts && !d.errors.alerts && !!d.alerts
  const reportsOk = d.loadedSections.reports && !d.errors.reports
  const queueSourcesOk = alertsOk && reportsOk
  const anyQueueSource = d.loadedSections.alerts || d.loadedSections.reports
  const chartsLoading = !preview && !error
  const chartsFailed = !!error && !preview
  const chartsStale = !!error && !!preview
  const chartStatus = chartsLoading
    ? 'Loading charts…'
    : chartsFailed
      ? `Charts could not be loaded: ${cleanError(error ?? '')}.`
      : chartsStale
        ? `Showing results from ${timeAgo(preview?.generated_at ?? null)}. The latest chart refresh failed: ${cleanError(error ?? '')}.`
        : null

  return (
    <div className="hx-page hx-cc">
      <div className="hx-cc-head">
        <div>
          <h1 tabIndex={-1}>Command center</h1>
          <p>
            {active
              ? `${hurricaneName(d.hurricane?.hurricane)} response work. Triage the needs action queue first.`
              : peace
                ? 'Readiness for the next evacuation. Assignment figures describe the plan, not live shelter supplies.'
                : unavailable
                  ? 'Hurricane status is unavailable. The last known figures remain below until a refresh succeeds.'
                  : 'Checking hurricane status…'}
          </p>
        </div>
      </div>

      {unavailable && (
        <div className="notice notice-error hx-cc-status" role="alert">
          <span>Hurricane status could not be loaded. Initiate and end actions stay disabled until a status refresh succeeds.</span>
          <button className="btn btn-sm" onClick={() => d.refresh()}><RefreshCw size={13} aria-hidden="true" /> Retry status</button>
        </div>
      )}

      {zeroHouseholds && (
        <p className="notice notice-info" role="status">
          No households are registered for this incident yet. Assignment figures and charts will populate when households are added.
        </p>
      )}

      {active && (
        <section className="hx-panel hx-feed hx-cc-queue" aria-labelledby="hx-queue-heading">
          <div className="hx-panel-title hx-queue-title">
            <div>
              <h2 id="hx-queue-heading" tabIndex={-1}>Needs action</h2>
              <p className="small muted">
                {queue.length > 0 ? `${queue.length} ${queue.length === 1 ? 'item needs' : 'items need'} a decision` : 'Open alerts and family requests'}
              </p>
            </div>
            <span className="hx-feed-links">
              <Link to="/alerts">All alerts</Link>
              <Link to="/comms/reports">Family reports</Link>
              <Link to="/comms/reports?status=resolved">Resolved</Link>
            </span>
          </div>
          {d.errors.alerts && (
            <p className="hx-feed-note" role="status">
              Alerts could not be updated{d.loadedSections.alerts ? '; the alert rows below are the last successful read' : ''}.
            </p>
          )}
          {d.errors.reports && (
            <p className="hx-feed-note" role="status">
              Family reports could not be updated{d.loadedSections.reports ? '; report rows below may be stale' : ''}.
            </p>
          )}
          {!anyQueueSource && !d.errors.alerts && !d.errors.reports ? (
            <p className="muted">Loading the alert and family-report queues…</p>
          ) : queue.length === 0 ? (
            queueSourcesOk && !d.errors.alerts && !d.errors.reports
              ? <Empty>Nothing needs action right now. Both the alert and family-report queues loaded successfully.</Empty>
              : <Empty>No items appear in the sources that loaded. Check the unavailable source above or retry the dashboard.</Empty>
          ) : (
            <ul className="hx-queue">
              {queue.slice(0, 6).map((q) => (
                <li key={q.key} className={`k-${q.kind}`}>
                  <div>
                    <div className="t">{q.title}</div>
                    <div className="m">
                      <span title={fullTime(q.when)}>{q.label}{q.when ? `, ${timeAgo(q.when)}` : ''}</span>
                      <span className="acts">
                        {q.shelterId && <Link className="btn btn-sm" to={`/map?shelter=${encodeURIComponent(q.shelterId)}`}>Show shelter</Link>}
                        {q.reportId && <Link className="btn btn-sm" to={`/map?report=${encodeURIComponent(q.reportId)}`}>Show on map</Link>}
                        {q.familyId && <Link className="btn btn-sm" to={`/families/${encodeURIComponent(q.familyId)}`}>View family</Link>}
                        {q.report && <ReportActions report={q.report} compact fallbackFocusId="hx-queue-heading" />}
                      </span>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {queue.length > 6 && (
            <p className="small muted hx-overflow">
              {queue.length - 6} more in <Link to="/alerts">Alerts</Link> and <Link to="/comms/reports">Family reports</Link>.
            </p>
          )}
        </section>
      )}

      <div className="hx-stats" aria-label="Key figures">
        {active ? (
          <>
            <Stat label="People assigned to shelters" value={m ? n(assignedPeople) : '—'}
              sub={m ? (zeroHouseholds ? 'No households registered yet' : `${n(assignedHouseholds)} of ${n(m.households)} households assigned · ${assignedShelters} ${assignedShelters === 1 ? 'shelter' : 'shelters'}`) : undefined}
              tone={assignedTone} />
            <Stat label="Assigned headroom" value={m ? (zeroHouseholds ? '—' : n(Math.max(0, plannedCapacity - assignedPeople))) : '—'}
              sub={m ? (zeroHouseholds ? `${n(plannedCapacity)} planned spaces, no households assigned` : `${pct(assignedPeople, plannedCapacity)}% of ${n(plannedCapacity)} planned capacity used · not live availability`) : undefined} />
            <Stat label="Assigned plans with every need met" value={m ? (assignedHouseholds > 0 ? `${pct(supportedHouseholds, assignedHouseholds)}%` : '—') : '—'}
              sub={m ? (assignedHouseholds > 0 ? `${n(supportedHouseholds)} of ${n(assignedHouseholds)} assigned households` : 'No households assigned') : undefined}
              tone={m ? plansTone : undefined} />
            <Stat label="Open help requests" value={n(helpOpen)} sub={`of ${n(d.reports.length)} reports · view open help`} tone={helpOpen > 0 ? 'bad' : undefined}
              to="/comms/reports?status=open&type=need_help" />
          </>
        ) : peace ? (
          <>
            <Stat label="Shelters on standby" value={n(openShelters.length)} sub={`${n(openCapacity)} planned spaces`} tone="good" />
            <Stat label="Households registered" value={m ? n(m.households) : '—'} sub={m ? `${n(m.people)} people` : undefined} to="/families" />
            <Stat label="Assigned plans with every need met" value={m ? (m.households > 0 ? n(supportedHouseholds) : '—') : '—'}
              sub={m ? (zeroHouseholds ? 'No households registered yet' : `of ${n(assignedHouseholds)} assigned households`) : undefined}
              tone={m ? plansTone : undefined} />
            <Stat label="Households with care needs on file" value={m ? n(m.households_with_needs) : '—'} sub="medical, access, pets, children or care" />
          </>
        ) : (
          <>
            <Stat label="Hurricane status" value={unavailable ? 'Unavailable' : 'Checking…'}
              sub={unavailable ? 'latest status request failed' : 'waiting for the latest status'} tone={unavailable ? 'bad' : undefined} />
            <Stat label="Shelters on file" value={n(openShelters.length)} sub={`${n(openCapacity)} planned spaces`} />
            <Stat label="Households registered" value={m ? n(m.households) : '—'} sub={m ? `${n(m.people)} people` : undefined} to="/families" />
            <Stat label="Households with care needs on file" value={m ? n(m.households_with_needs) : '—'} sub="medical, access, pets, children or care" />
          </>
        )}
      </div>

      {m && m.unassigned_households > 0 && (
        <p className="hx-cc-exception" role="note">
          <AlertTriangle size={15} aria-hidden="true" />
          <span>
            {n(m.unassigned_households)} {m.unassigned_households === 1 ? 'household is' : 'households are'} unassigned and excluded from plan-readiness counts.
            {' '}Assignment headroom covers assigned people only; shelter supply alerts remain separate.
          </span>
        </p>
      )}

      {chartStatus && (
        <div className="hx-cc-chartbar">
          <span role="status" aria-live="polite">{chartStatus}</span>
          {(chartsFailed || chartsStale) && (
            <button className="btn btn-sm" onClick={() => reload()}><RefreshCw size={13} aria-hidden="true" /> Retry charts</button>
          )}
        </div>
      )}

      <div className={`hx-cc-charts${chartsFailed ? ' is-unavailable' : ''}`} aria-busy={chartsLoading}>
        <section className="hx-panel hx-chart" aria-label={loadTitle}>
          <ChartHead title={loadTitle} sub={loadSub} />
          {preview ? <ShelterLoad metrics={preview.personalized} /> : <ChartPlaceholder loading={chartsLoading} />}
        </section>

        <section className="hx-panel hx-chart" aria-label="Needs coverage">
          <ChartHead title="Needs coverage" sub="Assignment-plan compatibility for each recorded need; live shelter supply alerts are separate" />
          {preview ? <NeedsCoverage metrics={preview.personalized} /> : <ChartPlaceholder loading={chartsLoading} />}
        </section>

        <section className="hx-panel hx-chart" aria-label="Haven compared with nearest-shelter routing">
          <ChartHead title="Haven vs nearest shelter" sub="The same households and shelters, routed two ways. Each pair shares one scale."
            action={<Link to="/evacuation-preview">Open preview <ArrowRight size={13} /></Link>} />
          {preview ? <Comparison haven={preview.personalized} nearest={preview.naive} /> : <ChartPlaceholder loading={chartsLoading} />}
        </section>
      </div>

      <div className="hx-cc-feeds">
        <section className="hx-panel hx-feed">
          <div className="hx-panel-title">
            <div><h2>Recent broadcasts</h2></div>
            <div className="hx-feed-meta">
              <FeedState loaded={d.loadedSections.updates} error={d.errors.updates} />
              <Link to="/comms/broadcasts">All broadcasts <ArrowRight size={13} /></Link>
            </div>
          </div>
          {d.errors.updates && (
            <p className="hx-feed-note" role="status">
              Broadcasts could not be updated{d.loadedSections.updates ? '; showing the last successful list' : ''}: {cleanError(d.errors.updates)}.
            </p>
          )}
          {!d.loadedSections.updates ? (!d.errors.updates && <p className="muted">Loading broadcasts…</p>)
            : recent.length === 0 ? <Empty>No broadcasts sent yet.</Empty> : (
              <div className="hx-casts">
                {recent.map((u) => (
                  <div key={u.id} className="hx-cast">
                    <div className="r1"><span className={`badge ${SEV_TONE[u.severity]}`}>{cap(u.severity)}</span><strong>{u.title}</strong></div>
                    <div className="r2">
                      <span>{u.target?.type === 'shelter' ? `Families assigned to ${shelterName(u.target.shelter_id)}` : 'All families'}</span>
                      <span title={fullTime(u.published_at)}>{timeAgo(u.published_at)}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
        </section>

        <section className="hx-panel hx-feed">
          <div className="hx-panel-title">
            <div><h2>Activity</h2></div>
            <div className="hx-feed-meta">
              <FeedState loaded={d.loadedSections.activity} error={d.errors.activity} />
            </div>
          </div>
          {d.errors.activity && (
            <p className="hx-feed-note" role="status">
              Activity could not be updated{d.loadedSections.activity ? '; showing the last successful list' : ''}: {cleanError(d.errors.activity)}.
            </p>
          )}
          {!d.loadedSections.activity ? (!d.errors.activity && <p className="muted">Loading activity…</p>)
            : d.activity.length === 0 ? <Empty>No activity yet.</Empty> : (
              <ol className="hx-timeline">
                {d.activity.slice(0, 10).map((a) => {
                  const link = REF_LINK[a.ref?.kind]
                  return (
                    <li key={a.id}>
                      <span className={`dot c-${a.type.split('_')[0]}`} aria-hidden="true" />
                      <div>
                        {link ? <Link to={link(a.ref.id)}>{a.summary}</Link> : a.summary}
                        <div className="meta" title={fullTime(a.created_at)}>{timeAgo(a.created_at)}, {a.actor?.name || 'System'}</div>
                      </div>
                    </li>
                  )
                })}
              </ol>
            )}
        </section>
      </div>
    </div>
  )
}

function hurricaneName(h: { name: string } | null | undefined) {
  return h ? h.name : 'Hurricane'
}

function FeedState({ loaded, error }: { loaded: boolean; error: string | null }) {
  if (error) return <span className={`hx-feed-state${loaded ? '' : ' is-bad'}`} title={error}>{loaded ? 'Stale' : 'Unavailable'}</span>
  if (!loaded) return <span className="hx-feed-state">Loading…</span>
  return <span className="hx-feed-state is-live">Live</span>
}

function Stat({ label, value, sub, tone, to }: { label: string; value: string; sub?: string; tone?: 'good' | 'bad'; to?: string }) {
  const body = (
    <>
      <span className="lbl">{tone && <i className={`dot ${tone}`} aria-label={tone === 'good' ? 'OK' : 'Needs attention'} />}{label}</span>
      <b>{value}</b>
      {sub && <span>{sub}</span>}
      {to && <span className="hx-more">View <ArrowRight size={12} aria-hidden="true" /></span>}
    </>
  )
  return to
    ? <Link className="hx-panel hx-stat hx-cc-stat hx-cc-stat-link" to={to} aria-label={`${label}: ${value}. ${sub ?? ''}`}>{body}</Link>
    : <div className="hx-panel hx-stat hx-cc-stat">{body}</div>
}

function ChartHead({ title, sub, action }: { title: string; sub: string; action?: ReactNode }) {
  return (
    <div className="hx-chart-head">
      <div><h2>{title}</h2><p>{sub}</p></div>
      {action}
    </div>
  )
}

function ChartPlaceholder({ loading }: { loading: boolean }) {
  return loading
    ? <div className="hx-chart-skeleton" aria-hidden="true"><i /><i /><i /><i /></div>
    : <p className="muted">Charts are unavailable until the preview request succeeds. Use Retry charts above.</p>
}

// One bar per shelter on a shared scale: the faint track is capacity, the fill is assigned people.
function ShelterLoad({ metrics }: { metrics: EvacuationMetrics }) {
  const rows = [...metrics.shelters].filter((s) => s.total_people > 0 || s.people > 0).sort((a, b) => b.total_people - a.total_people)
  if (metrics.households === 0) return <Empty>No households are registered, so assigned shelter loads are zero.</Empty>
  if (!rows.length) return <Empty>No shelters are configured for this incident yet.</Empty>
  const max = Math.max(1, ...rows.map((s) => Math.max(s.total_people, s.people)))
  return (
    <ul className="hx-bars wrap">
      {rows.map((s) => {
        const ratio = s.total_people > 0 ? s.people / s.total_people : 1
        const level = s.people > s.total_people ? 'over' : ratio > 0.9 ? 'high' : 'ok'
        const levelText = level === 'over' ? 'Over capacity' : level === 'high' ? 'Near capacity' : null
        const text = `${n(s.people)} / ${n(s.total_people)}${s.people_over_capacity ? ` · ${n(s.people_over_capacity)} over` : ` · ${pct(s.people, s.total_people)}%`}${levelText ? ` · ${levelText}` : ''}`
        return (
          <li key={s.shelter_id} title={`${s.name}: ${n(s.people)} people assigned, capacity ${n(s.total_people)}${levelText ? `, ${levelText.toLowerCase()}` : ''}`}>
            <span className="lbl">{s.name}</span>
            <span className="plot">
              <i className="track" style={{ width: `${(s.total_people / max) * 100}%` }} />
              <i className={`fill lvl-${level}`} style={{ width: `${(s.people / max) * 100}%` }} />
            </span>
            <span className={`val ${level === 'over' ? 'tone-bad' : ''}`}>{text}</span>
          </li>
        )
      })}
    </ul>
  )
}

// Stacked bar per need: met (green) then unmet (red), with supported and total always written out.
function NeedsCoverage({ metrics }: { metrics: EvacuationMetrics }) {
  const rows = REQUIREMENTS.map((r) => metrics.needs.find((x) => x.requirement === r)).filter((x): x is NonNullable<typeof x> => !!x && x.households > 0)
  if (!rows.length) return <Empty>No household has a listed need.</Empty>
  const max = Math.max(...rows.map((r) => r.households))
  return (
    <>
      <div className="hx-legend" aria-hidden="true"><span><i className="sw met" />Supported</span><span><i className="sw unmet" />Not supported</span></div>
      <ul className="hx-bars">
        {rows.map((r) => {
          const met = r.households - r.unmet_households
          return (
            <li key={r.requirement} title={`${REQ_LABEL[r.requirement]}: ${n(met)} supported, ${n(r.unmet_households)} not supported, ${n(r.households)} households total`}>
              <span className="lbl">{REQ_LABEL[r.requirement]}</span>
              <span className="plot stack">
                {met > 0 && <i className="seg met" style={{ width: `${(met / max) * 100}%` }} />}
                {r.unmet_households > 0 && <i className="seg unmet" style={{ width: `${(r.unmet_households / max) * 100}%` }} />}
              </span>
              <span className={`val ${r.unmet_households ? 'tone-bad' : ''}`}>
                {n(met)} of {n(r.households)} supported{r.unmet_households ? ` · ${n(r.unmet_households)} not supported` : ''}
              </span>
            </li>
          )
        })}
      </ul>
    </>
  )
}

// Paired bars per measure, each pair on its own scale. Travel is shown as a trade-off, not a score.
function Comparison({ haven, nearest }: { haven: EvacuationMetrics; nearest: EvacuationMetrics }) {
  const groups: { label: string; a: number | null; b: number | null; fmt: (v: number | null) => string }[] = [
    { label: 'Households with unmet needs', a: haven.unmet_households, b: nearest.unmet_households, fmt: (v) => (v == null ? 'Not available' : n(v)) },
    { label: 'People over shelter capacity', a: haven.people_over_capacity, b: nearest.people_over_capacity, fmt: (v) => (v == null ? 'Not available' : n(v)) },
    { label: 'Average travel', a: haven.travel.mean_km, b: nearest.travel.mean_km, fmt: (v) => (v == null ? 'Not available' : km(v)) },
  ]
  return (
    <div className="hx-compare-chart">
      {groups.map((g) => {
        const max = Math.max(g.a ?? 0, g.b ?? 0) || 1
        return (
          <div key={g.label} className="grp">
            <div className="glbl">{g.label}</div>
            <ul className="hx-bars tight">
              <li title={`Haven: ${g.fmt(g.a)}`}>
                <span className="lbl">Haven</span>
                <span className="plot"><i className="fill haven" style={{ width: `${g.a == null ? 0 : (g.a / max) * 100}%` }} /></span>
                <span className="val">{g.fmt(g.a)}</span>
              </li>
              <li title={`Nearest shelter: ${g.fmt(g.b)}`}>
                <span className="lbl">Nearest shelter</span>
                <span className="plot"><i className="fill nearest" style={{ width: `${g.b == null ? 0 : (g.b / max) * 100}%` }} /></span>
                <span className="val">{g.fmt(g.b)}</span>
              </li>
            </ul>
          </div>
        )
      })}
    </div>
  )
}

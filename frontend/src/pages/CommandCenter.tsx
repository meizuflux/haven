import { useEffect, useMemo, useRef, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, RefreshCw } from 'lucide-react'
import type { EvacuationMetrics } from '../api/types'
import { useData } from '../data'
import { cap, fullTime, timeAgo } from '../lib/format'
import { sectionState } from '../lib/refresh'
import { SEV_TONE, isOpenHelp, needsAction, reportLink } from '../lib/ops'
import { REQUIREMENTS, REQ_LABEL, canonicalRequirement, km, needTotals, requirementLabel, useEvacuationPreview } from '../lib/evac'
import {
  COMPATIBILITY_MISMATCH_LABEL,
  formatDeficits,
  placementTally,
  resourceDeficitRows,
} from '../lib/outcomes'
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

// The headline placement figure is the confirmed count the backend reports,
// never households minus compatibility mismatches. An absent outcome map is
// unknown, not "everyone confirmed".
function confirmedStat(m: EvacuationMetrics | null | undefined) {
  if (!m) return { value: '—', tone: undefined as 'good' | 'bad' | undefined }
  const tally = placementTally(m)
  if (!tally.reported) return { value: 'Unknown', sub: 'placement outcomes not reported', tone: undefined }
  return {
    value: n(tally.confirmed ?? 0),
    sub: `of ${n(m.households)} households · ${n(tally.provisional ?? 0)} provisional · ${n(tally.requiresIntervention ?? 0)} need intervention`,
    tone: (tally.requiresIntervention ?? 0) > 0 ? 'bad' as const : (tally.confirmed ?? 0) === m.households ? 'good' as const : undefined,
  }
}

// The status center: no map (that lives on Operations map), just headline figures and charts. The
// header shows the hurricane status. Peace shows readiness; an active hurricane shows the published assignments.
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
  const confirmed = confirmedStat(m)
  // People in the plan come from the shelter loads, which is the same figure the
  // load chart shows. They are planned placements, not confirmed arrivals.
  const assignedPeople = m ? m.shelters.reduce((total, shelter) => total + shelter.people, 0) : null
  const helpOpen = d.reports.filter(isOpenHelp).length
  const queue = useMemo(() => needsAction(d.alerts, d.reports), [d.alerts, d.reports])
  const recent = [...d.updates].sort((a, b) => (b.published_at || '').localeCompare(a.published_at || '')).slice(0, 4)
  const shelterName = (id: string) => d.shelters.find((s) => s.id === id)?.name ?? 'one shelter'
  const openShelters = d.shelters.filter((s) => s.status !== 'closed')
  const capacity = openShelters.reduce((t, s) => t + s.capacity.total_people, 0)
  const alertsOk = d.loadedSections.alerts && d.errors.alerts == null && !!d.alerts
  const reportsOk = d.loadedSections.reports && d.errors.reports == null
  const queueSourcesOk = alertsOk && reportsOk
  const anyQueueSource = d.loadedSections.alerts || d.loadedSections.reports
  const charts = sectionState(!!preview, error)
  const chartStatus = charts === 'loading'
    ? 'Loading charts…'
    : charts === 'unavailable'
      ? `Charts could not be loaded: ${cleanError(error ?? '')}.`
      : charts === 'stale'
        ? `Showing results from ${timeAgo(preview?.generated_at ?? null)}. The latest chart refresh failed: ${cleanError(error ?? '')}.`
        : null
  const loadTitle = active ? 'Shelter load in the Haven plan' : peace ? 'Planned shelter load' : 'Shelter load'
  const loadSub = active
    ? 'Planned placements at each shelter against its capacity. Not confirmed arrivals.'
    : peace
      ? 'Where households would go if an evacuation were ordered now'
      : 'Last known load while hurricane status is unavailable'

  return (
    <div className="hx-page hx-cc">
      <h1 className="sr-only">Command center</h1>
      {unavailable && (
        <p className="notice notice-error hx-cc-status" role="alert">
          Hurricane status could not be loaded. Initiate and stop actions stay disabled until a status refresh succeeds.
        </p>
      )}
      <div className="hx-stats" aria-label="Key figures">
        {active ? (
          <>
            <Stat label="People placed by the plan" value={assignedPeople != null ? n(assignedPeople) : '—'} sub={`in ${openShelters.length} ${openShelters.length === 1 ? 'shelter' : 'shelters'} · planned, not arrivals`} />
            <Stat label="Spaces planned free" value={assignedPeople != null ? n(Math.max(0, capacity - assignedPeople)) : '—'} sub={assignedPeople != null ? `${pct(assignedPeople, capacity)}% of ${n(capacity)} planned` : undefined} />
            <Stat label="Confirmed placements" value={confirmed.value} sub={confirmed.sub} tone={confirmed.tone} />
            <Stat label="Open help requests" value={n(helpOpen)} sub={`of ${n(d.reports.length)} reports`} tone={helpOpen > 0 ? 'bad' : undefined} to="/comms/reports" />
          </>
        ) : peace ? (
          <>
            <Stat label="Shelters on standby" value={n(openShelters.length)} sub={`${n(capacity)} spaces ready`} tone="good" />
            <Stat label="Households registered" value={m ? n(m.households) : '—'} sub={m ? `${n(m.people)} people` : undefined} to="/families" />
            <Stat label="Confirmed placements" value={confirmed.value} sub={confirmed.sub} tone={confirmed.tone} />
            <Stat label="Households with care needs on file" value={m ? n(m.households_with_needs) : '—'} sub="medical, access, pets, children or care" />
          </>
        ) : (
          <>
            <Stat label="Hurricane status" value={unavailable ? 'Unavailable' : 'Checking…'}
              sub={unavailable ? 'latest status request failed' : 'waiting for the latest status'} tone={unavailable ? 'bad' : undefined} />
            <Stat label="Shelters on file" value={n(openShelters.length)} sub={`${n(capacity)} spaces recorded`} />
            <Stat label="Households registered" value={m ? n(m.households) : '—'} sub={m ? `${n(m.people)} people` : undefined} to="/families" />
            <Stat label="Households with care needs on file" value={m ? n(m.households_with_needs) : '—'} sub="medical, access, pets, children or care" />
          </>
        )}
      </div>

      {m && <PlacementOutcomesPanel metrics={m} />}

      {chartStatus && (
        <div className="hx-cc-chartbar">
          <span role="status" aria-live="polite">{chartStatus}</span>
          {(charts === 'unavailable' || charts === 'stale') && (
            <button className="btn btn-sm" onClick={() => reload()}><RefreshCw size={13} aria-hidden="true" /> Retry charts</button>
          )}
        </div>
      )}

      <div className="hx-cc-charts" aria-busy={charts === 'loading'}>
        <section className="hx-panel hx-chart" aria-label={loadTitle}>
          <ChartHead title={loadTitle} sub={loadSub} />
          {m ? <ShelterLoad metrics={m} /> : <ChartPlaceholder loading={charts === 'loading'} />}
        </section>

        <section className="hx-panel hx-chart" aria-label="Needs coverage">
          <ChartHead title="Needs coverage" sub="Households with each listed need, and whether their assigned shelter is compatible" />
          {m ? <NeedsCoverage metrics={m} /> : <ChartPlaceholder loading={charts === 'loading'} />}
        </section>

        <section className="hx-panel hx-chart" aria-label="Haven compared with nearest-shelter routing">
          <ChartHead title="Haven vs nearest shelter" sub="The same households and shelters, routed two ways"
            action={<Link to="/evacuation-preview">Compare plans <ArrowRight size={13} /></Link>} />
          {preview ? <Comparison haven={preview.personalized} nearest={preview.naive} /> : <ChartPlaceholder loading={charts === 'loading'} />}
        </section>
      </div>

      <div className="hx-cc-feeds three">
        <section className="hx-panel hx-feed">
          <div className="hx-panel-title"><h2>Needs action</h2><Link to="/alerts">All alerts <ArrowRight size={13} /></Link></div>
          {d.errors.alerts != null && (
            <p className="hx-feed-note" role="status">
              Alerts could not be updated{d.loadedSections.alerts ? '; the alert rows below are the last successful read' : ''}.
            </p>
          )}
          {d.errors.reports != null && (
            <p className="hx-feed-note" role="status">
              Family reports could not be updated{d.loadedSections.reports ? '; report rows below may be stale' : ''}.
            </p>
          )}
          {!anyQueueSource && d.errors.alerts == null && d.errors.reports == null ? (
            <p className="muted">Loading the alert and family-report queues…</p>
          ) : queue.length === 0 ? (
            queueSourcesOk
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
                        {q.report && <Link className="btn btn-sm" to={reportLink(q.report.id)}>Open report</Link>}
                        {q.shelterId && <Link className="btn btn-sm" to={`/map?shelter=${encodeURIComponent(q.shelterId)}`}>Show shelter</Link>}
                        {q.reportId && <Link className="btn btn-sm" to={`/map?report=${encodeURIComponent(q.reportId)}`}>Show on map</Link>}
                        {q.familyId && <Link className="btn btn-sm" to={`/families/${encodeURIComponent(q.familyId)}`}>View family</Link>}
                        {q.report && <ReportActions report={q.report} compact />}
                      </span>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {queue.length > 6 && <p className="small muted" style={{ marginTop: 8 }}>{queue.length - 6} more in Alerts and Family reports.</p>}
        </section>

        <section className="hx-panel hx-feed">
          <div className="hx-panel-title">
            <h2>Recent broadcasts</h2>
            <span className="hx-feed-meta">
              <FeedState loaded={d.loadedSections.updates} error={d.errors.updates} />
              <Link to="/comms/broadcasts">All broadcasts <ArrowRight size={13} /></Link>
            </span>
          </div>
          {d.errors.updates != null && (
            <p className="hx-feed-note" role="status">
              Broadcasts could not be updated{d.loadedSections.updates ? '; showing the last successful list' : ''}: {cleanError(d.errors.updates)}.
            </p>
          )}
          {!d.loadedSections.updates ? (d.errors.updates == null && <p className="muted">Loading broadcasts…</p>)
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
            <h2>Activity</h2>
            <span className="hx-feed-meta">
              <FeedState loaded={d.loadedSections.activity} error={d.errors.activity} />
            </span>
          </div>
          {d.errors.activity != null && (
            <p className="hx-feed-note" role="status">
              Activity could not be updated{d.loadedSections.activity ? '; showing the last successful list' : ''}: {cleanError(d.errors.activity)}.
            </p>
          )}
          {!d.loadedSections.activity ? (d.errors.activity == null && <p className="muted">Loading activity…</p>)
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

function Stat({ label, value, sub, tone, to }: { label: string; value: string; sub?: string; tone?: 'good' | 'bad'; to?: string }) {
  const body = (
    <>
      <span className="lbl">{tone && <i className={`dot ${tone}`} aria-label={tone === 'good' ? 'OK' : 'Needs attention'} />}{label}</span>
      <b>{value}</b>
      {sub && <span>{sub}</span>}
    </>
  )
  return to ? <Link className="hx-panel hx-stat hx-cc-stat" to={to}>{body}</Link> : <div className="hx-panel hx-stat hx-cc-stat">{body}</div>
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
  return <p className="muted">{loading ? 'Loading…' : 'Charts are unavailable until the preview request succeeds. Use Retry charts above.'}</p>
}

function FeedState({ loaded, error }: { loaded: boolean; error: string | null }) {
  const state = sectionState(loaded, error)
  if (state === 'stale') return <span className="badge t-amber" title={error ?? undefined}>Stale</span>
  if (state === 'unavailable') return <span className="badge t-red" title={error ?? undefined}>Unavailable</span>
  if (state === 'loading') return <span className="badge t-muted">Loading…</span>
  return <span className="badge t-green">Live</span>
}

// One bar per shelter on a shared scale: the faint track is capacity, the fill is assigned people.
function ShelterLoad({ metrics }: { metrics: EvacuationMetrics }) {
  const rows = [...metrics.shelters].filter((s) => s.total_people > 0 || s.people > 0).sort((a, b) => b.total_people - a.total_people)
  const max = Math.max(1, ...rows.map((s) => Math.max(s.total_people, s.people)))
  return (
    <ul className="hx-bars wrap">
      {rows.map((s) => {
        const ratio = s.total_people > 0 ? s.people / s.total_people : 1
        const level = s.people > s.total_people ? 'over' : ratio > 0.9 ? 'high' : 'ok'
        const text = `${n(s.people)} / ${n(s.total_people)}${s.people_over_capacity ? ` · ${n(s.people_over_capacity)} over` : ` · ${pct(s.people, s.total_people)}%`}`
        return (
          <li key={s.shelter_id} title={`${s.name}: ${n(s.people)} people planned, capacity ${n(s.total_people)}`}>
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

// Stacked bar per need: met (green) then unmet (red), with the counts written out beside it.
// Alias spellings are folded onto canonical supports, so wheelchair access is one row.
function NeedsCoverage({ metrics }: { metrics: EvacuationMetrics }) {
  const totals = needTotals(metrics)
  const order = [...REQUIREMENTS, ...Array.from(totals.keys()).filter((key) => !REQUIREMENTS.includes(key))]
  const rows = order
    .map((requirement) => ({ requirement, ...(totals.get(requirement) ?? { households: 0, unmet_households: 0 }) }))
    .filter((row) => row.households > 0)
  if (!rows.length) return <Empty>No household has a listed need.</Empty>
  const max = Math.max(...rows.map((r) => r.households))
  return (
    <>
      <div className="hx-legend" aria-hidden="true"><span><i className="sw met" />Compatible</span><span><i className="sw unmet" />Not compatible</span></div>
      <ul className="hx-bars">
        {rows.map((r) => {
          const met = r.households - r.unmet_households
          const label = REQ_LABEL[canonicalRequirement(r.requirement)] ?? requirementLabel(r.requirement)
          return (
            <li key={r.requirement} title={`${label}: ${n(met)} compatible, ${n(r.unmet_households)} not compatible`}>
              <span className="lbl">{label}</span>
              <span className="plot stack">
                {met > 0 && <i className="seg met" style={{ width: `${(met / max) * 100}%` }} />}
                {r.unmet_households > 0 && <i className="seg unmet" style={{ width: `${(r.unmet_households / max) * 100}%` }} />}
              </span>
              <span className={`val ${r.unmet_households ? 'tone-bad' : ''}`}>{r.unmet_households ? `${n(r.unmet_households)} not compatible` : `${n(met)} / ${n(r.households)}`}</span>
            </li>
          )
        })}
      </ul>
      <p className="small muted" style={{ marginTop: 8 }}>These are household compatibility mismatches, not an all-needs-met measure. Aggregate resource shortages are shown under placement outcomes.</p>
    </>
  )
}

// Three separate totals plus the quantified resource units. Nothing here is
// added to the compatibility-mismatch count, so a household is counted once.
function PlacementOutcomesPanel({ metrics }: { metrics: EvacuationMetrics }) {
  const tally = placementTally(metrics)
  const deficits = resourceDeficitRows(metrics)
  const total = tally.total || 1
  const rows = [
    { key: 'confirmed', label: 'Confirmed', value: tally.confirmed ?? 0, level: 'lvl-ok' },
    { key: 'provisional', label: 'Provisional', value: tally.provisional ?? 0, level: 'lvl-high' },
    { key: 'intervention', label: 'Requires intervention', value: tally.requiresIntervention ?? 0, level: 'lvl-over' },
  ]
  return (
    <section className="hx-panel" aria-label="Placement outcomes" style={{ marginTop: 14 }}>
      <div className="hx-panel-title">
        <h2>Placement outcomes</h2>
        <span className="small muted">Each household counted once</span>
      </div>
      {tally.reported ? (
        <ul className="hx-bars tight" aria-label="Households by placement outcome">
          {rows.map((row) => (
            <li key={row.key} title={`${row.label}: ${n(row.value)} of ${n(tally.total ?? 0)} households`}>
              <span className="lbl">{row.label}</span>
              <span className="plot"><i className={`fill ${row.level}`} style={{ width: `${(row.value / total) * 100}%` }} /></span>
              <span className={`val ${row.key === 'intervention' && row.value > 0 ? 'tone-bad' : ''}`}>{n(row.value)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">Placement outcomes are unknown: the preview did not report them.</p>
      )}
      <p className="small" style={{ marginTop: 8 }}>
        <span className="muted">Quantified resource deficits: </span>
        {formatDeficits(deficits)}
      </p>
      <p className="small muted">Resource deficits are units, not households, and are not added to the outcome counts.</p>
    </section>
  )
}

// Paired bars per measure, each pair on its own scale. Travel is shown as a trade-off, not a score.
function Comparison({ haven, nearest }: { haven: EvacuationMetrics; nearest: EvacuationMetrics }) {
  const groups: { label: string; a: number; b: number; fmt: (v: number) => string }[] = [
    { label: COMPATIBILITY_MISMATCH_LABEL, a: haven.unmet_households, b: nearest.unmet_households, fmt: n },
    { label: 'People over shelter capacity', a: haven.people_over_capacity, b: nearest.people_over_capacity, fmt: n },
    { label: 'Average travel', a: haven.travel.mean_km ?? 0, b: nearest.travel.mean_km ?? 0, fmt: (v) => km(v) },
  ]
  return (
    <div className="hx-compare-chart">
      {groups.map((g) => {
        const max = Math.max(g.a, g.b) || 1
        return (
          <div key={g.label} className="grp">
            <div className="glbl">{g.label}</div>
            <ul className="hx-bars tight">
              <li title={`Haven: ${g.fmt(g.a)}`}>
                <span className="lbl">Haven</span>
                <span className="plot"><i className="fill haven" style={{ width: `${(g.a / max) * 100}%` }} /></span>
                <span className="val">{g.fmt(g.a)}</span>
              </li>
              <li title={`Nearest shelter: ${g.fmt(g.b)}`}>
                <span className="lbl">Nearest shelter</span>
                <span className="plot"><i className="fill nearest" style={{ width: `${(g.b / max) * 100}%` }} /></span>
                <span className="val">{g.fmt(g.b)}</span>
              </li>
            </ul>
          </div>
        )
      })}
    </div>
  )
}

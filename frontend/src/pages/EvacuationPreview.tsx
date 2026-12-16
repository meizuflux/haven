import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { Play, RefreshCw, X } from 'lucide-react'
import type { EvacuationHousehold, EvacuationMetrics, Requirement } from '../api/types'
import { ApiError } from '../api'
import * as live from '../api/live'
import { useData } from '../data'
import { Meter, ResidentViewLink, Seg } from '../components/ui'
import OpsMap from '../components/OpsMap'
import EvacCanvas, { type EvacFilter, type EvacPhase, type EvacPin } from '../components/EvacCanvas'
import AllocationDraftPanel from '../components/AllocationDraftPanel'
import SolverDiagnosticsPanel from '../components/SolverDiagnosticsPanel'
import { useHurricanePhase } from '../components/HurricaneDialogs'
import { REQUIREMENTS, km, needTotals, pct, requirementLabel, unmetLabel, hasUnmet, useEvacuationPreview, type Algo } from '../lib/evac'
import {
  COMPATIBILITY_MISMATCH_LABEL,
  comparisonHeadline,
  formatDeficits,
  placementTally,
  resourceDeficitRows,
} from '../lib/outcomes'
import {
  allocationDraftPath,
  allocationPublishPath,
  isStaleDraftConflict,
  kmDelta,
  type AllocationDraft,
  type PreviewWithDiagnostics,
} from '../lib/allocation'
import { errorMessage, placementStatus, PLACEMENT_LABEL, PLACEMENT_TONE } from '../lib/ops'
import '../components/operator.css'

// The allocation draft/publish endpoints are additive and not part of the
// generated LiveApi yet. Delegate to the transport that already exists instead
// of duplicating request handling: same headers, token, demo mapping and error
// shape as every other call.
const request = (live as unknown as {
  request: <T>(method: string, path: string, body?: unknown) => Promise<T>
}).request

const NO_LAYERS = { shelters: false, families: false, reports: false }

type Row = {
  key: string
  label: string
  naive: string
  personalized: string
  delta: { text: string; tone: string } | null
  filter?: EvacFilter
}

function countDelta(n: number, p: number): Row['delta'] {
  const d = p - n
  if (d === 0) return { text: 'same', tone: 't-muted' }
  return { text: `${d > 0 ? '+' : '−'}${Math.abs(d).toLocaleString()}`, tone: d < 0 ? 't-green' : 't-red' }
}

// Travel is a trade-off, not a score: show the difference without judging it.
function travelDelta(n: number | null, p: number | null): Row['delta'] {
  if (n == null || p == null) return null
  const d = p - n
  if (Math.abs(d) < 0.05) return { text: 'same', tone: 't-muted' }
  return { text: `${d > 0 ? '+' : '−'}${Math.abs(d).toFixed(1)} km`, tone: 't-muted' }
}

export function buildRows(naive: EvacuationMetrics, pers: EvacuationMetrics): Row[] {
  const rows: Row[] = [{
    key: 'any', label: COMPATIBILITY_MISMATCH_LABEL, filter: 'any',
    naive: naive.unmet_households.toLocaleString(), personalized: pers.unmet_households.toLocaleString(),
    delta: countDelta(naive.unmet_households, pers.unmet_households),
  }]
  const naiveNeeds = needTotals(naive)
  const persNeeds = needTotals(pers)
  for (const r of REQUIREMENTS) {
    const nn = naiveNeeds.get(r)
    const pn = persNeeds.get(r)
    const total = Math.max(nn?.households ?? 0, pn?.households ?? 0)
    rows.push({
      key: r, label: unmetLabel(r), filter: r,
      naive: `${nn?.unmet_households ?? 0} / ${total}`, personalized: `${pn?.unmet_households ?? 0} / ${total}`,
      delta: countDelta(nn?.unmet_households ?? 0, pn?.unmet_households ?? 0),
    })
  }
  rows.push(
    { key: 'over', label: 'People over capacity', naive: naive.people_over_capacity.toLocaleString(), personalized: pers.people_over_capacity.toLocaleString(), delta: countDelta(naive.people_over_capacity, pers.people_over_capacity) },
    { key: 'crowded', label: 'Overcrowded shelters', naive: String(naive.overcrowded_shelters), personalized: String(pers.overcrowded_shelters), delta: countDelta(naive.overcrowded_shelters, pers.overcrowded_shelters) },
    { key: 'idle', label: 'Idle shelters', naive: String(naive.idle_shelters), personalized: String(pers.idle_shelters), delta: countDelta(naive.idle_shelters, pers.idle_shelters) },
    {
      key: 'util', label: 'Utilization range', delta: null,
      naive: `${pct(naive.min_utilization)}–${pct(naive.max_utilization)}`, personalized: `${pct(pers.min_utilization)}–${pct(pers.max_utilization)}`,
    },
    { key: 'km', label: 'Average travel', naive: km(naive.travel.mean_km), personalized: km(pers.travel.mean_km), delta: travelDelta(naive.travel.mean_km, pers.travel.mean_km) },
    { key: 'kmnc', label: 'Average travel without a car', naive: km(naive.travel.no_car_mean_km), personalized: km(pers.travel.no_car_mean_km), delta: travelDelta(naive.travel.no_car_mean_km, pers.travel.no_car_mean_km) },
  )
  return rows
}

const filterLabel = (f: Requirement | 'any') => (f === 'any' ? COMPATIBILITY_MISMATCH_LABEL : unmetLabel(f))

export default function EvacuationPreview() {
  const d = useData()
  const phase = useHurricanePhase()
  const location = useLocation()
  const { preview: rawPreview, loading, error, reload } = useEvacuationPreview(d.disasterId)
  // Never render a preview that belongs to the previous disaster during a switch.
  const preview = rawPreview && rawPreview.disaster_id === d.disasterId ? (rawPreview as PreviewWithDiagnostics) : null
  const [algo, setAlgo] = useState<Algo>(() => (phase === 'active' ? 'personalized' : 'naive'))
  const [run, setRun] = useState<EvacPhase>('ready')
  const [filter, setFilter] = useState<EvacFilter>(null)
  const [focusFamilyId, setFocusFamilyId] = useState<string | null>(null)
  const [draft, setDraft] = useState<AllocationDraft | null>(null)
  const [draftBusy, setDraftBusy] = useState(false)
  const [draftError, setDraftError] = useState<string | null>(null)
  const [draftStale, setDraftStale] = useState(false)
  const [published, setPublished] = useState<string | null>(null)
  const previousPhase = useRef(phase)
  const draftShelterSignature = useRef<string | null>(null)
  const disasterRef = useRef(d.disasterId)
  disasterRef.current = d.disasterId
  const lastDisaster = useRef(d.disasterId)
  const draftSeq = useRef(0)
  const publishSeq = useRef(0)

  // Drafts, filters, run state, and published notices are all scoped to one
  // disaster; clear them and invalidate in-flight draft requests on a switch.
  useEffect(() => {
    if (lastDisaster.current === d.disasterId) return
    lastDisaster.current = d.disasterId
    draftSeq.current += 1
    publishSeq.current += 1
    setRun('ready')
    setFilter(null)
    setFocusFamilyId(null)
    setDraft(null)
    setDraftBusy(false)
    setDraftError(null)
    setDraftStale(false)
    setPublished(null)
    draftShelterSignature.current = null
  }, [d.disasterId])

  const households = preview?.households
  const extraPoints = useMemo(() => (households ?? []).map((h): [number, number] => [h.location.latitude, h.location.longitude]), [households])
  // The dashboard re-polls shelters every few seconds as new objects. Key the pins on their values so a
  // poll never rebuilds (and so never disturbs) the animation.
  const shelterKey = d.shelters.filter((s) => s.status !== 'closed')
    .map((s) => `${s.id}|${s.name}|${s.location.latitude}|${s.location.longitude}`).join('\n')
  const pins = useMemo<EvacPin[]>(() => {
    if (!preview || !shelterKey) return []
    const totals = new Map(preview[algo].shelters.map((s) => [s.shelter_id, s.total_people]))
    return shelterKey.split('\n').map((line) => {
      const [id, name, lat, lng] = line.split('|')
      return { id, name, lat: Number(lat), lng: Number(lng), total: totals.get(id) ?? 0 }
    })
  }, [preview, algo, shelterKey])

  const rows = useMemo(() => (preview ? buildRows(preview.naive, preview.personalized) : []), [preview])
  const metrics = preview?.[algo]
  // Only the active order's Haven plan is live. The nearest-shelter column is a
  // comparison baseline, and a peace-time Haven plan is still a preview.
  const livePublished = phase === 'active' && algo === 'personalized'
  const highlighted = useMemo(() => {
    if (!households || !filter) return 0
    return households.filter((h) => hasUnmet(h[algo], filter)).length
  }, [households, filter, algo])
  const focusedHousehold = useMemo(
    () => (focusFamilyId ? (households?.find((h) => h.family_id === focusFamilyId) ?? null) : null),
    [focusFamilyId, households],
  )
  const shelterSignature = useMemo(
    () => d.shelters.map((s) => `${s.id}:${s.status}:${s.capacity.total_people}:${s.capacity.available_people}:${s.updated_at}`).join('|'),
    [d.shelters],
  )

  // An order navigates here with a fresh state value. Show the published Haven
  // plan, never the nearest-shelter preview the operator may have left open, and
  // refetch because the order changes what is published. This also covers the
  // case where the operator is already on this page when the order is issued.
  const issuedAt = (location.state as { issuedAt?: number } | null)?.issuedAt
  useEffect(() => {
    if (!issuedAt) return
    setAlgo('personalized')
    setFilter(null)
    setFocusFamilyId(null)
    setRun('ready')
    setDraft(null)
    setDraftError(null)
    setDraftStale(false)
    void reload()
  }, [issuedAt, reload])

  // A successful status poll that flips peace -> active also selects the
  // published plan, drops stale filters and refetches, including after a reload.
  useEffect(() => {
    const previous = previousPhase.current
    previousPhase.current = phase
    if (phase === 'active' && previous !== 'active') {
      setAlgo('personalized')
      setFilter(null)
      setFocusFamilyId(null)
      setRun('ready')
      setDraft(null)
      setDraftError(null)
      setDraftStale(false)
      void reload()
    } else if (phase === 'peace' && previous === 'active') {
      setDraft(null)
      setDraftError(null)
      setDraftStale(false)
      setPublished(null)
      setFilter(null)
      setFocusFamilyId(null)
    }
  }, [phase, reload])

  // Shelter capacity or status changes while a draft is open make that draft
  // unsafe to publish. The revision check stays the final authority.
  useEffect(() => {
    if (!draft) {
      draftShelterSignature.current = shelterSignature
      return
    }
    if (draftShelterSignature.current != null && draftShelterSignature.current !== shelterSignature) {
      setDraftStale(true)
    }
  }, [shelterSignature, draft])

  const pick = (a: Algo) => { setAlgo(a); setRun('ready') }
  const toggleFilter = (f: EvacFilter) => {
    setFilter((current) => {
      const next = current === f ? null : f
      if (next) setFocusFamilyId(null)
      return next
    })
  }
  const focusHousehold = (id: string) => {
    setFocusFamilyId(id || null)
    if (id) setFilter(null)
  }
  const shelterName = (id: string | null) => (id ? d.shelters.find((s) => s.id === id)?.name ?? id : 'Unassigned')

  const createDraft = async () => {
    const disasterId = d.disasterId
    if (!disasterId) return
    const mine = ++draftSeq.current
    setDraftBusy(true)
    setDraftError(null)
    setPublished(null)
    try {
      const next = await request<AllocationDraft>('POST', allocationDraftPath(disasterId))
      if (mine !== draftSeq.current || disasterRef.current !== disasterId) return
      setDraft(next)
      setDraftStale(false)
      draftShelterSignature.current = shelterSignature
    } catch (e) {
      if (mine !== draftSeq.current || disasterRef.current !== disasterId) return
      setDraftError(errorMessage(e))
    } finally {
      if (mine === draftSeq.current && disasterRef.current === disasterId) setDraftBusy(false)
    }
  }

  const publishDraft = async () => {
    const disasterId = d.disasterId
    if (!disasterId || !draft) return
    const revision = draft.revision
    const mine = ++publishSeq.current
    const draftAtStart = draftSeq.current
    setDraftBusy(true)
    setDraftError(null)
    try {
      await request<{ published: boolean }>('POST', allocationPublishPath(disasterId), { revision })
    } catch (e) {
      if (mine !== publishSeq.current || disasterRef.current !== disasterId) return
      setDraftError(errorMessage(e))
      if (e instanceof ApiError && isStaleDraftConflict(e)) setDraftStale(true)
      setDraftBusy(false)
      return
    }
    if (mine !== publishSeq.current || draftAtStart !== draftSeq.current || disasterRef.current !== disasterId) return
    setDraft(null)
    setDraftStale(false)
    setPublished(revision)
    setFilter(null)
    setFocusFamilyId(null)
    setAlgo('personalized')
    setRun('ready')
    setDraftBusy(false)
    // The plan is live even if a follow-up refresh fails; the poll retries.
    await Promise.allSettled([d.refresh(), reload()])
  }

  return (
    <div className="hx-overview hx-evac">
      <div className="hx-mapcol">
        <OpsMap shelters={d.shelters} layers={NO_LAYERS} fitKey={`${d.disasterId}:${preview ? 1 : 0}`} extraPoints={extraPoints} popups={false}>
          {preview && <EvacCanvas households={preview.households} pins={pins} algo={algo} phase={run} onDone={() => setRun('done')} filter={filter} focusFamilyId={focusFamilyId} />}
        </OpsMap>

        <div className="hx-float hx-evac-controls">
          <div className="row">
            <Seg label="Routing method" value={algo} onChange={pick}
              options={[['naive', 'Nearest shelter'], ['personalized', 'Haven personalized']]} />
            {run === 'done'
              ? <button className="btn" onClick={() => setRun('running')}><Play size={13} /> Replay preview</button>
              : <button className="btn btn-primary" onClick={() => setRun('running')} disabled={!preview || run === 'running'}><Play size={13} /> {run === 'running' ? 'Running…' : 'Run preview'}</button>}
            {phase === 'peace' && <span className="small muted">Issue the evacuation order from the dashboard header.</span>}
            {phase === null && <span className="small muted" role="status">Checking hurricane status…</span>}
          </div>
          {phase === 'unavailable' && (
            <span className="small" style={{ color: 'var(--red)' }} role="alert">Hurricane status unavailable; the order action stays disabled until a status refresh succeeds.</span>
          )}
          <span className="small muted">Simulation · straight-line paths, not routes. Reduced-motion settings jump to the final assignment.</span>
        </div>

        <div className="hx-float hx-layers" aria-label="Legend">
          <div className="key" style={{ borderTop: 0, paddingTop: 0 }}>
            <span><i style={{ background: '#9fb2c6' }} />No special needs</span>
            <span><i style={{ background: '#4fc48d' }} />Needs compatible</span>
            <span><i style={{ background: '#f2615e' }} />Compatibility mismatch</span>
          </div>
        </div>
        {!preview && (
          <div className="hx-float hx-banner" role={error ? 'alert' : 'status'} style={{ top: 96, color: 'var(--text)', background: 'var(--glass)', borderColor: 'var(--line)' }}>
            {error
              ? `Preview could not be loaded: ${error}`
              : !d.disasterId
                ? 'No hurricane selected.'
                : 'Loading evacuation preview…'}
          </div>
        )}
      </div>

      <aside className="hx-side">
        <section aria-label="Summary">
          <div className="hx-panel-title">
            <h2>Nearest shelter vs Haven</h2>
            <button className="btn btn-sm" onClick={reload} disabled={loading}><RefreshCw size={12} /> {loading ? 'Computing…' : 'Recompute'}</button>
          </div>
          {error && <p className="notice notice-error" role="alert">{error}</p>}
          {!preview && !error && (
            <p className="muted" role="status">
              {!d.disasterId ? 'Select a hurricane to load the preview.' : loading ? 'Loading evacuation preview…' : 'Loading preview…'}
            </p>
          )}
          {preview && (
            <>
              <div className="hx-plan-banner">
                <div className="row">
                  <span className={`badge ${
                    phase === 'active'
                      ? (livePublished ? 't-green' : 't-blue')
                      : phase === 'peace'
                        ? (algo === 'personalized' ? 't-blue' : 't-muted')
                        : phase === 'unavailable' ? 't-amber' : 't-muted'
                  }`}>
                    {phase === 'active'
                      ? (algo === 'personalized' ? 'Published Haven plan' : 'Nearest-shelter baseline')
                      : phase === 'peace'
                        ? (algo === 'personalized' ? 'Haven plan preview' : 'Nearest-shelter baseline')
                        : phase === 'unavailable' ? 'Status unavailable' : 'Checking status'}
                  </span>
                  {phase === 'active' && <span className="badge t-red">Evacuation active</span>}
                </div>
                <p>
                  {phase === 'active'
                    ? (algo === 'personalized'
                      ? 'This is the published Haven plan. Nearest-shelter figures stay available as the baseline comparison.'
                      : 'The Haven plan is published; this column is the nearest-shelter baseline for comparison only.')
                    : phase === 'peace'
                      ? 'No order is active. Compare both plans before issuing an evacuation order.'
                      : phase === 'unavailable'
                        ? 'Hurricane status is unavailable, so the dashboard cannot confirm whether an evacuation order is active. Refresh before relying on the published plan.'
                        : 'Checking whether an evacuation order is active. You can still review both plans while status loads.'}
                </p>
              </div>
              <p className="hx-evac-headline">{comparisonHeadline(preview.naive, preview.personalized)}</p>
              <p className="small muted">{preview.personalized.households.toLocaleString()} households, {preview.personalized.people.toLocaleString()} people. Supply labels are availability signals, not inventory.</p>
              <PlacementOutcomes metrics={preview.personalized} />

              {published && livePublished && (
                <div className="notice notice-ok" role="status">
                  <p>Plan {published.slice(0, 8)} is published. Households and the resident view now use these assignments.</p>
                  <div style={{ marginTop: 8 }}><ResidentViewLink label="Check resident view" /></div>
                </div>
              )}

              {phase === 'active' && (draft ? (
                <AllocationDraftPanel
                  draft={draft}
                  shelterName={shelterName}
                  busy={draftBusy}
                  stale={draftStale}
                  error={draftError}
                  onRecompute={createDraft}
                  onDiscard={() => { setDraft(null); setDraftError(null); setDraftStale(false) }}
                  onPublish={publishDraft}
                />
              ) : (
                <div className="hx-draft-free">
                  <div className="row">
                    <button className="btn" onClick={createDraft} disabled={draftBusy || !households}>
                      <RefreshCw size={13} /> {draftBusy ? 'Computing draft…' : 'Preview reallocation'}
                    </button>
                    <span className="small muted">Review proposed moves before changing the live plan.</span>
                  </div>
                  {draftError && <p className="notice notice-error" role="alert">{draftError}</p>}
                </div>
              ))}

              <ul className="hx-evac-deltas" aria-label="Headline comparison">
                <DeltaCard
                  label={COMPATIBILITY_MISMATCH_LABEL}
                  value={preview.personalized.unmet_households.toLocaleString()}
                  sub={`Nearest: ${preview.naive.unmet_households.toLocaleString()}`}
                  change={countDelta(preview.naive.unmet_households, preview.personalized.unmet_households)?.text}
                  tone={preview.personalized.unmet_households < preview.naive.unmet_households ? 'good' : preview.personalized.unmet_households > preview.naive.unmet_households ? 'bad' : 'neutral'}
                />
                <DeltaCard
                  label="People over capacity"
                  value={preview.personalized.people_over_capacity.toLocaleString()}
                  sub={`Nearest: ${preview.naive.people_over_capacity.toLocaleString()}`}
                  change={countDelta(preview.naive.people_over_capacity, preview.personalized.people_over_capacity)?.text}
                  tone={preview.personalized.people_over_capacity < preview.naive.people_over_capacity ? 'good' : preview.personalized.people_over_capacity > preview.naive.people_over_capacity ? 'bad' : 'neutral'}
                />
                <DeltaCard
                  label="Average travel"
                  value={km(preview.personalized.travel.mean_km)}
                  sub={`Nearest: ${km(preview.naive.travel.mean_km)}`}
                  change={preview.personalized.travel.mean_km != null && preview.naive.travel.mean_km != null
                    ? kmDelta(preview.personalized.travel.mean_km - preview.naive.travel.mean_km)
                    : undefined}
                  tone="neutral"
                />
              </ul>

              {filter && (
                <div className="hx-evac-filter" role="status">
                  <span>Highlighting <b>{filterLabel(filter)}</b> · {highlighted.toLocaleString()} {highlighted === 1 ? 'household' : 'households'} with {algo === 'naive' ? 'nearest-shelter' : 'Haven'} routing</span>
                  <button className="btn btn-sm" onClick={() => setFilter(null)}><X size={12} /> Clear</button>
                </div>
              )}
              <div className="hx-table-wrap">
                <table className={`hx-table hx-compare sel-${algo}`} aria-label="Nearest shelter and Haven plan comparison">
                  <caption className="sr-only">Households, capacity and travel under the nearest-shelter baseline and the Haven plan. The selected plan is marked in its column header.</caption>
                  <thead>
                    <tr>
                      <th scope="col">Metric</th>
                      <th scope="col" className="num c-naive">Nearest{algo === 'naive' && <span className="hx-sel">Selected</span>}</th>
                      <th scope="col" className="num c-personalized">Haven{algo === 'personalized' && <span className="hx-sel">Selected</span>}</th>
                      <th scope="col" className="num">Change</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.key} className={r.filter && filter === r.filter ? 'is-filter' : ''}>
                        <th scope="row">
                          {r.filter ? (
                            <button type="button" className="hx-linkbtn" aria-pressed={filter === r.filter} onClick={() => toggleFilter(r.filter ?? null)}>{r.label}</button>
                          ) : r.label}
                        </th>
                        <td className="num c-naive">{r.naive}</td>
                        <td className="num c-personalized">{r.personalized}</td>
                        <td className="num">{r.delta ? <span className={`badge ${r.delta.tone}`}>{r.delta.text}</span> : <span className="muted">—</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="small muted">Select a need to highlight the affected households on the map. The change column is Haven minus nearest shelter. Need rows are per-household compatibility mismatches; quantified resource deficits are listed above and are not added to them.</p>

              <div className="hx-household-pick">
                <label htmlFor="hx-household-pick">Inspect a household</label>
                <select id="hx-household-pick" value={focusFamilyId ?? ''} onChange={(e) => focusHousehold(e.target.value)}>
                  <option value="">All households</option>
                  {preview.households.map((h) => (
                    <option key={h.family_id} value={h.family_id}>Family {h.family_id} · {h.people} {h.people === 1 ? 'person' : 'people'}</option>
                  ))}
                </select>
              </div>
              {focusedHousehold && (
                <HouseholdDetail
                  household={focusedHousehold}
                  algo={algo}
                  shelterName={shelterName}
                  onClear={() => setFocusFamilyId(null)}
                />
              )}

              <SolverDiagnosticsPanel diagnostics={preview.diagnostics} />

              {phase === 'active' && <div style={{ marginTop: 12 }}><ResidentViewLink /></div>}
            </>
          )}
        </section>

        {metrics && (
          <section aria-label="Shelter load">
            <div className="hx-panel-title"><h2>Shelter load</h2><span className="small muted">{algo === 'naive' ? 'Nearest shelter' : 'Haven personalized'}</span></div>
            <ul className="hx-loadbars">
              {[...metrics.shelters].sort((a, b) => b.people - a.people).map((s) => {
                const over = s.people > s.total_people
                const ratio = s.total_people > 0 ? s.people / s.total_people : s.people > 0 ? 1 : 0
                return (
                  <li key={s.shelter_id}>
                    <div className="r1"><span className="nm">{s.name}</span><span className={over ? 'over' : 'muted'}>{s.people.toLocaleString()} / {s.total_people.toLocaleString()}{over ? ` · +${s.people_over_capacity.toLocaleString()}` : ''}</span></div>
                    <Meter value={ratio} level={over ? 'full' : ratio > 0.9 ? 'low' : 'ok'} thin />
                  </li>
                )
              })}
            </ul>
          </section>
        )}
      </aside>
    </div>
  )
}

function PlacementOutcomes({ metrics }: { metrics: EvacuationMetrics }) {
  const tally = placementTally(metrics)
  const deficits = resourceDeficitRows(metrics)
  const value = (count: number | null) => (count == null ? 'Unknown' : count.toLocaleString())
  const confirmedTone = !tally.reported
    ? 'neutral'
    : (tally.confirmed ?? 0) === metrics.households
      ? 'good'
      : (tally.requiresIntervention ?? 0) > 0 ? 'bad' : 'neutral'
  const reasons = Object.entries(metrics.placement_reasons ?? {})
    .filter(([, count]) => typeof count === 'number' && Number.isFinite(count) && count > 0)
    .sort((a, b) => (b[1] as number) - (a[1] as number))
  return (
    <>
      <p className="small muted" style={{ marginTop: 10 }}>Haven personalized placement outcomes</p>
      <ul className="hx-evac-deltas" aria-label="Haven personalized placement outcomes">
        <DeltaCard
          label="Confirmed placements"
          value={value(tally.confirmed)}
          sub={tally.reported ? `of ${metrics.households.toLocaleString()} households` : 'outcomes not reported'}
          tone={confirmedTone}
        />
        <DeltaCard
          label="Provisional placements"
          value={value(tally.provisional)}
          sub="awaiting confirmation"
          tone="neutral"
        />
        <DeltaCard
          label="Requires intervention"
          value={value(tally.requiresIntervention)}
          sub="no confirmed placement"
          tone={(tally.requiresIntervention ?? 0) > 0 ? 'bad' : 'neutral'}
        />
      </ul>
      <p className="small muted">
        Each household appears in one outcome. Resource deficits: {formatDeficits(deficits)}. Deficits count units, not households.
      </p>
      {reasons.length > 0 && (
        <p className="small muted">
          Placement reasons: {reasons.map(([reason, count]) => `${reason.replace(/_/g, ' ')} ${(count as number).toLocaleString()}`).join(', ')}.
        </p>
      )}
    </>
  )
}

function DeltaCard({ label, value, sub, change, tone }: {
  label: string
  value: string
  sub: string
  change?: string
  tone: 'good' | 'bad' | 'neutral'
}) {
  return (
    <li className={`is-${tone}`}>
      <span className="lbl">{label}</span>
      <span className="val">{value}</span>
      <span className="sub">{sub}{change ? ` · ${change}` : ''}</span>
    </li>
  )
}

function HouseholdDetail({ household, algo, shelterName, onClear }: {
  household: EvacuationHousehold
  algo: Algo
  shelterName: (id: string | null) => string
  onClear: () => void
}) {
  const destination = household[algo]
  const needs = destination.unmet
  const placement = placementStatus(destination.placement_status)
  const reasons = destination.reasons ?? []
  return (
    <div className="hx-household-detail" role="status">
      <div className="r1">
        <b>Family {household.family_id}</b>
        <span className="small muted">{household.people} {household.people === 1 ? 'person' : 'people'} · {household.has_car ? 'has a car' : 'no car'}</span>
      </div>
      <p className="small">
        {algo === 'naive' ? 'Nearest-shelter' : 'Haven personalized'} destination:{' '}
        <b>{destination.shelter_id ? shelterName(destination.shelter_id) : 'No shelter assigned'}</b>
        {destination.distance_km != null ? ` · ${km(destination.distance_km)}` : ''}
      </p>
      {placement && (
        <div className="row" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <span className={`badge ${PLACEMENT_TONE[placement]}`}>{PLACEMENT_LABEL[placement]}</span>
          {reasons.map((reason) => (
            <span key={reason} className="badge t-muted">{reason.replace(/_/g, ' ')}</span>
          ))}
        </div>
      )}
      {needs.length > 0 ? (
        <div className="needs">
          <span className="small muted">Not compatible here:</span>
          {needs.map((need) => <span key={need} className="badge t-red">{unmetLabel(need)}</span>)}
        </div>
      ) : (
        <p className="small muted">No compatibility mismatch is recorded at this destination.</p>
      )}
      {household.requirements.length > 0 && (
        <p className="small muted">Recorded needs: {household.requirements.map((need) => requirementLabel(need)).join(', ')}.</p>
      )}
      <div><button type="button" className="btn btn-sm" onClick={onClear}>Clear household</button></div>
    </div>
  )
}

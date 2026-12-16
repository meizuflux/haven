import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ArrowLeft, Pencil } from 'lucide-react'
import { api, ApiError } from '../api'
import type { Family, FamilyPatch, Plan } from '../api/types'
import { useData } from '../data'
import { cap, fullTime } from '../lib/format'
import { isValidCoordinate, validLocation } from '../lib/geo'
import {
  MOBILITY_OPTIONS,
  mobilityLabel,
  needsOf,
  petCountLabel,
  petsPatch,
  triStateLabel,
  type FamilyNeeds,
  type Mobility,
} from '../lib/needs'
import { SEV_TONE, PLACEMENT_LABEL, PLACEMENT_TONE, errorMessage, placementStatus } from '../lib/ops'
import OpsMap from '../components/OpsMap'
import { Empty, Modal } from '../components/ui'
import { useHurricanePhase } from '../components/HurricaneDialogs'

export default function FamilyDetail() {
  const { id = '' } = useParams()
  const d = useData()
  const [family, setFamily] = useState<Family | null>(null)
  const [plan, setPlan] = useState<Plan | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [planError, setPlanError] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    let active = true
    setFamily(null); setPlan(null); setError(null); setPlanError(null)
    setEditing(false)
    api.getFamily(id).then((v) => { if (active) setFamily(v) }).catch((e) => { if (active) setError(errorMessage(e)) })
    api.getPlan(id)
      .then((v) => { if (active) v ? setPlan(v) : setPlanError('No plan has been generated yet.') })
      .catch((e) => { if (active) setPlanError(e instanceof ApiError && e.status === 404 ? 'No plan has been generated yet.' : errorMessage(e)) })
    return () => { active = false }
  }, [id, revision])
  const close = useCallback(() => setEditing(false), [])

  const shelter = plan?.shelter ?? null
  const liveShelter = shelter ? d.shelters.find((s) => s.id === shelter.id) : undefined
  // Follow the live shelter record when available so the route line matches the
  // minimap marker even if the snapshot in the plan is older.
  const destinationShelter = liveShelter ?? shelter
  const home = family?.location ?? null
  const line: [number, number][] | null = home && destinationShelter
    && validLocation(home) && validLocation(destinationShelter.location)
    ? [[home.latitude, home.longitude], [destinationShelter.location.latitude, destinationShelter.location.longitude]]
    : null
  const needs = family ? needsOf(family) : null
  const placement = plan ? placementStatus(plan.placement_status) : null

  return (
    <div className="hx-page">
      <Link className="hx-back" to="/families"><ArrowLeft size={14} /> Families</Link>
      {error && <p className="notice notice-error" role="alert">{error}</p>}
      {!family ? !error && <Empty>Loading family…</Empty> : <>
        <div className="hx-head">
          <div>
            <h1>Family {family.id}</h1>
            <p>{family.adults} {family.adults === 1 ? 'adult' : 'adults'} and {family.children} {family.children === 1 ? 'child' : 'children'}{shelter ? `, planned for ${shelter.name}` : ''}</p>
          </div>
          <div className="actions">
            <button className="btn" onClick={() => setEditing(true)}>
              <Pencil size={14} /> Edit profile
            </button>
          </div>
        </div>

        <div className="hx-family">
          <div style={{ display: 'grid', gap: 18 }}>
            <section className="hx-panel hx-panel-pad" style={{ display: 'grid', gap: 14 }}>
              <h2>Household</h2>
              <div className="hx-facts">
                <div className="hx-fact"><b>{family.adults}</b><span>Adults</span></div>
                <div className="hx-fact"><b>{family.children}</b><span>Children</span></div>
                <div className={`hx-fact ${family.resources.has_car ? '' : 'on'}`}><b>{family.resources.has_car ? 'Yes' : 'No'}</b><span>Has a car</span></div>
                <div className="hx-fact"><b>{mobilityLabel(needs?.mobility)}</b><span>Mobility</span></div>
                <div className="hx-fact"><b>{petCountLabel(needs?.pet_count ?? (needs?.pets ? null : 0))}</b><span>Animals</span></div>
                <div className={`hx-fact ${needs?.immediate_medication ? 'on' : ''}`}><b>{needs?.immediate_medication ? 'Yes' : 'No'}</b><span>Needs medication now</span></div>
              </div>
              <dl className="hx-dl">
                <dt>Step-free access</dt><dd>{triStateLabel(needs?.step_free_access, 'Required', 'Not needed')}</dd>
                <dt>Equipment power</dt><dd>{triStateLabel(needs?.equipment_power, 'Required', 'Not needed')}</dd>
                <dt>Refrigerated storage</dt><dd>{triStateLabel(needs?.refrigeration, 'Required', 'Not needed')}</dd>
                <dt>Pickup needed</dt><dd>{triStateLabel(needs?.pickup_required, 'Yes', 'No')}</dd>
                <dt>Medical notes</dt><dd>{needs?.medical_notes || <span className="muted">None</span>}</dd>
                <dt>Accessibility</dt><dd>{needs?.accessibility_notes || <span className="muted">None</span>}</dd>
                <dt>Other special care</dt><dd>{needs?.other_special_care || <span className="muted">None</span>}</dd>
                <dt>Location</dt><dd className="mono">{family.location.latitude}, {family.location.longitude}</dd>
              </dl>
              <p className="small muted">Unknown means the household has not told us. It is never treated as “none”.</p>
            </section>
            <div className="hx-minimap">
              <OpsMap
                shelters={liveShelter ? [liveShelter] : []}
                home={home}
                line={line}
                fitKey={`${family.id}-${destinationShelter?.id || 'none'}-${home?.latitude ?? ''}-${home?.longitude ?? ''}-${destinationShelter?.location.latitude ?? ''}-${destinationShelter?.location.longitude ?? ''}`}
                popups={false}
                zoomControl={false}
              />
            </div>
          </div>

          <section className="hx-panel hx-panel-pad" style={{ display: 'grid', gap: 14 }}>
            <div className="hx-panel-title" style={{ margin: 0 }}>
              <h2>Current plan</h2>
              <span className="row">
                {placement && <span className={`badge ${PLACEMENT_TONE[placement]}`}>{PLACEMENT_LABEL[placement]}</span>}
                {plan && <span className={`badge ${plan.status === 'no_match' ? 't-red' : 't-blue'}`}>{plan.status === 'no_match' ? 'No match' : 'Recommended'}</span>}
              </span>
            </div>
            {planError ? <p className="muted">{planError}</p> : !plan ? <Empty>Loading plan…</Empty> : <>
              <div>
                <div style={{ fontSize: 18, fontWeight: 700 }}>{shelter ? <Link to={`/map?shelter=${encodeURIComponent(shelter.id)}`}>{shelter.name}</Link> : 'No shelter in this plan'}</div>
                {shelter && <div className="muted small">{shelter.address}, {cap(shelter.status)}</div>}
              </div>
              {placement === 'provisional' && (
                <p className="notice notice-warn" role="status">
                  This placement is provisional. The household is not confirmed at this shelter yet.
                </p>
              )}
              {placement === 'requires_intervention' && (
                <p className="notice notice-error" role="alert">
                  This household has no confirmed placement and still needs intervention.
                </p>
              )}
              <p>{plan.reason}</p>
              <div className="small muted">Version {plan.version}, updated {fullTime(plan.updated_at)}. Capacity {plan.capacity_reserved ? 'reserved' : 'not reserved'}.</div>
              {plan.instructions.length > 0 && <div><h3 style={{ marginBottom: 6 }}>Instructions sent to the family</h3><ul className="hx-list">{plan.instructions.map((x, i) => <li key={i}>{x}</li>)}</ul></div>}
              <div>
                <h3 style={{ marginBottom: 6 }}>Plan alerts</h3>
                {plan.alerts.length === 0 ? <p className="muted">No plan alerts.</p> : (
                  <ul className="hx-list">{plan.alerts.map((a, i) => <li key={`${a.code}-${i}`}><span className={`badge ${SEV_TONE[a.severity] || 't-muted'}`}>{cap(a.severity)}</span> {a.message}</li>)}</ul>
                )}
              </div>
              {shelter && (
                <details>
                  <summary>Shelter details in this plan</summary>
                  <dl className="hx-dl">
                    <dt>Listed capacity</dt><dd>{shelter.capacity.total_people} people</dd>
                    <dt>Pets</dt><dd>{shelter.capabilities.pets_allowed ? 'Yes' : 'No'}</dd>
                    <dt>Child friendly</dt><dd>{shelter.capabilities.child_friendly ? 'Yes' : 'No'}</dd>
                    <dt>Wheelchair accessible</dt><dd>{shelter.capabilities.wheelchair_accessible ? 'Yes' : 'No'}</dd>
                    <dt>Medical staff</dt><dd>{shelter.capabilities.medical_staff.join(', ') || 'None listed'}</dd>
                    <dt>Special care</dt><dd>{shelter.capabilities.special_care_notes || 'None listed'}</dd>
                    <dt>Supplies</dt><dd>{Object.entries(shelter.resources).map(([k, v]) => `${cap(k)}: ${v}`).join(', ')}</dd>
                  </dl>
                </details>
              )}
            </>}
          </section>
        </div>
        {editing && <EditFamily key={family.id} family={family} onClose={close} onSaved={() => { close(); setRevision((v) => v + 1) }} />}
      </>}
    </div>
  )
}

type Draft = Pick<Family, 'adults' | 'children' | 'location' | 'resources'> & { needs: FamilyNeeds }
type NoteKey = 'medical_notes' | 'accessibility_notes' | 'other_special_care'
const NOTES: [NoteKey, string][] = [['medical_notes', 'Medical notes'], ['accessibility_notes', 'Accessibility notes'], ['other_special_care', 'Other special care']]
type TriKey = 'step_free_access' | 'equipment_power' | 'refrigeration' | 'pickup_required'
const TRI_FIELDS: { key: TriKey; label: string; yes: string; no: string }[] = [
  { key: 'step_free_access', label: 'Step-free access', yes: 'Required', no: 'Not needed' },
  { key: 'equipment_power', label: 'Equipment power', yes: 'Required', no: 'Not needed' },
  { key: 'refrigeration', label: 'Refrigerated storage', yes: 'Required', no: 'Not needed' },
  { key: 'pickup_required', label: 'Pickup needed', yes: 'Yes', no: 'No' },
]

const triValue = (value: boolean | null | undefined) => (value == null ? '' : value ? 'yes' : 'no')
const shown = (n: number) => (Number.isFinite(n) ? n : '')
const parseTri = (raw: string): boolean | null => (raw === '' ? null : raw === 'yes')

function EditFamily({ family, onClose, onSaved }: { family: Family; onClose: () => void; onSaved: () => void }) {
  const d = useData()
  const phase = useHurricanePhase()
  const active = phase === 'active'
  const peace = phase === 'peace'
  const statusKnown = active || peace
  const [draft, setDraft] = useState<Draft>(() => structuredClone({
    adults: family.adults,
    children: family.children,
    location: family.location,
    needs: needsOf(family),
    resources: family.resources,
  }))
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const needs = (patch: Partial<FamilyNeeds>) => setDraft((x) => ({ ...x, needs: { ...x.needs, ...patch } }))
  const location = (patch: Partial<Draft['location']>) => setDraft((x) => ({ ...x, location: { ...x.location, ...patch } }))

  function setPetCount(raw: string) {
    if (raw === '') return needs({ pet_count: null })
    const value = Number(raw)
    if (!Number.isInteger(value) || value < 0 || value > 99) return
    needs({ pet_count: value, pets: value > 0 })
  }

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setError(null)
    if (phase === 'unavailable') return setError('Hurricane status is unavailable. Refresh before saving changes.')
    if (phase === null) return setError('Hurricane status is still loading. Try again in a moment.')
    if (![draft.adults, draft.children].every((n) => Number.isInteger(n) && n >= 0)) {
      return setError('Adults and children must be whole numbers of zero or more.')
    }
    if (draft.adults + draft.children < 1) return setError('A household needs at least one person.')
    if (draft.needs.pet_count != null && (!Number.isInteger(draft.needs.pet_count) || draft.needs.pet_count < 0 || draft.needs.pet_count > 99)) {
      return setError('The number of animals must be a whole number from 0 to 99, or blank if unknown.')
    }
    if (!isValidCoordinate(draft.location.latitude, draft.location.longitude)) {
      return setError('Enter a latitude between -90 and 90 and a longitude between -180 and 180.')
    }
    setBusy(true)
    try {
      await d.mutate((client) => client.updateFamily(family.id, draft as unknown as FamilyPatch))
      onSaved()
    } catch (err) {
      setError(errorMessage(err))
      setBusy(false)
    }
  }

  return (
    <Modal title="Edit family profile" onClose={onClose} wide>
      <form className="hx-form" onSubmit={save}>
        <div className="hx-row">
          <label className="hx-field"><span>Adults</span><input type="number" min="0" step="1" required value={shown(draft.adults)} onChange={(e) => setDraft((x) => ({ ...x, adults: e.target.valueAsNumber }))} /></label>
          <label className="hx-field"><span>Children</span><input type="number" min="0" step="1" required value={shown(draft.children)} onChange={(e) => setDraft((x) => ({ ...x, children: e.target.valueAsNumber }))} /></label>
        </div>
        <div className="hx-row">
          <label className="hx-field"><span>Latitude</span><input type="number" min="-90" max="90" step="any" required value={shown(draft.location.latitude)} onChange={(e) => location({ latitude: e.target.valueAsNumber })} /></label>
          <label className="hx-field"><span>Longitude</span><input type="number" min="-180" max="180" step="any" required value={shown(draft.location.longitude)} onChange={(e) => location({ longitude: e.target.valueAsNumber })} /></label>
        </div>

        <fieldset className="hx-fieldset">
          <legend>Mobility and access</legend>
          <div className="hx-row">
            <label className="hx-field"><span>Mobility</span>
              <select value={draft.needs.mobility ?? ''} onChange={(e) => needs({ mobility: (e.target.value || null) as Mobility | null })}>
                {MOBILITY_OPTIONS.map((option) => <option key={option.value || 'unknown'} value={option.value}>{option.label}</option>)}
              </select>
            </label>
            <label className="hx-field"><span>Number of animals</span>
              <input type="number" min="0" max="99" step="1" inputMode="numeric" placeholder="Unknown"
                value={draft.needs.pet_count ?? ''} onChange={(e) => setPetCount(e.target.value)} />
            </label>
          </div>
          <div className="hx-checks">
            <label><input type="checkbox" checked={draft.resources.has_car} onChange={(e) => setDraft((x) => ({ ...x, resources: { ...x.resources, has_car: e.target.checked } }))} /> Has a car</label>
            <label><input type="checkbox" checked={draft.needs.pets} onChange={(e) => needs(petsPatch(draft.needs, e.target.checked))} /> Has pets</label>
            <label><input type="checkbox" checked={draft.needs.immediate_medication} onChange={(e) => needs({ immediate_medication: e.target.checked })} /> Needs medication now</label>
          </div>
          <p className="small muted">Leave the animal count blank when it is unknown. Zero means none.</p>
        </fieldset>

        <fieldset className="hx-fieldset">
          <legend>Structured requirements</legend>
          <div className="hx-row">
            {TRI_FIELDS.map((field) => (
              <label className="hx-field" key={field.key}>
                <span>{field.label}</span>
                <select value={triValue(draft.needs[field.key])} onChange={(e) => needs({ [field.key]: parseTri(e.target.value) })}>
                  <option value="">Unknown</option>
                  <option value="yes">{field.yes}</option>
                  <option value="no">{field.no}</option>
                </select>
              </label>
            ))}
          </div>
          <p className="small muted">These fields drive matching and allocation. Notes below stay optional context.</p>
        </fieldset>

        {NOTES.map(([k, label]) => (
          <label className="hx-field" key={k}><span>{label}</span><textarea rows={2} value={draft.needs[k] || ''} onChange={(e) => needs({ [k]: e.target.value || null })} /></label>
        ))}
        <p className="small muted">
          {active
            ? 'Saving changes does not republish the live plan. Review and publish a draft from the evacuation preview.'
            : peace
              ? 'Saving relevant changes recomputes plans for the hurricane.'
              : phase === 'unavailable'
                ? 'Hurricane status is unavailable, so saving stays disabled until a status refresh succeeds.'
                : 'Checking hurricane status before saving is enabled.'}
        </p>
        {error && <p className="notice notice-error" role="alert">{error}</p>}
        <div className="hx-form-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy || !statusKnown}>
            {busy ? 'Saving…' : phase === 'unavailable' ? 'Status unavailable' : phase === null ? 'Checking status…' : 'Save changes'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

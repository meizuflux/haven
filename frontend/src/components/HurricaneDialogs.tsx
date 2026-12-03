import { useState, type FormEvent } from 'react'
import { useAuth } from '../auth'
import { useData } from '../data'
import { isDemoMode } from '../demo/mode'
import type { HurricanePhaseState } from '../lib/hurricane'
import { errorMessage } from '../lib/ops'
import { Modal } from './ui'

// null while the first status request is in flight; 'unavailable' when the
// latest request failed or finished without a usable status. Only a status
// object for the selected disaster can mean peace or active.
export function useHurricanePhase(): HurricanePhaseState | null {
  return useData().hurricanePhase
}

const STATUS_CHECKING = 'Hurricane status is still loading. Try again in a moment.'
const STATUS_UNAVAILABLE = 'Hurricane status is unavailable. Refresh the dashboard before changing the hurricane.'

export function InitiateHurricaneDialog({ onClose, returnFocus }: { onClose: (success?: boolean) => void; returnFocus?: () => HTMLElement | null }) {
  const d = useData()
  const phase = useHurricanePhase()
  const canInitiate = phase === 'peace'
  const [name, setName] = useState('Hurricane Delia')
  const [category, setCategory] = useState(4)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!canInitiate) return setError(phase === 'unavailable' ? STATUS_UNAVAILABLE : STATUS_CHECKING)
    const trimmed = name.trim()
    if (!trimmed || trimmed.length > 60) return setError('Enter a hurricane name of 1 to 60 characters.')
    setPending(true)
    setError(null)
    try {
      await d.mutate((api, id) => api.initiateHurricane(id, { name: trimmed, category }))
      onClose(true)
    } catch (err) {
      setError(errorMessage(err))
      setPending(false)
    }
  }

  return (
    <Modal title="Initiate hurricane" onClose={() => !pending && onClose(false)} returnFocus={returnFocus}>
      <form className="hx-form" onSubmit={submit}>
        <div className="hx-row">
          <label className="hx-field">
            <span>Name</span>
            <input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} disabled={pending} required />
          </label>
          <label className="hx-field">
            <span>Category</span>
            <select value={category} onChange={(e) => setCategory(Number(e.target.value))} disabled={pending}>
              {[1, 2, 3, 4, 5].map((c) => <option key={c} value={c}>Category {c}</option>)}
            </select>
          </label>
        </div>
        <p className="muted">Publishes a critical evacuation broadcast and every household's personalized shelter assignment.</p>
        {phase === 'unavailable' && <p className="notice notice-error" role="alert">{STATUS_UNAVAILABLE}</p>}
        {phase === 'active' && <p className="notice notice-error" role="alert">A hurricane is already active.</p>}
        {error && <p className="notice notice-error" role="alert">{error}</p>}
        <div className="hx-form-actions">
          <button type="button" className="btn" onClick={() => onClose(false)} disabled={pending}>Cancel</button>
          <button type="submit" className="btn btn-danger" disabled={pending || !canInitiate}>
            {pending ? 'Initiating…' : phase === 'unavailable' ? 'Status unavailable' : canInitiate ? 'Initiate' : 'Checking status…'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

export function ResetHurricaneDialog({ onClose, returnFocus }: { onClose: (success?: boolean) => void; returnFocus?: () => HTMLElement | null }) {
  const d = useData()
  const phase = useHurricanePhase()
  const canReset = phase === 'active'
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const incident = d.disaster?.name || 'this incident'
  const hurricane = d.hurricane?.hurricane
  const event = hurricane ? `${hurricane.name} (Category ${hurricane.category})` : 'this evacuation'

  async function confirm() {
    if (!canReset) return setError(phase === 'unavailable' ? STATUS_UNAVAILABLE : 'No evacuation is active.')
    setPending(true)
    setError(null)
    try {
      await d.mutate((api, id) => api.resetHurricane(id))
      onClose(true)
    } catch (err) {
      setError(errorMessage(err))
      setPending(false)
    }
  }

  return (
    <Modal title="End evacuation" onClose={() => !pending && onClose(false)} returnFocus={returnFocus}>
      <div className="hx-form">
        <p>
          Ends {event} for <strong>{incident}</strong> and returns the dashboard to all clear.
          It removes the evacuation-order broadcast and initiation activity created when this
          evacuation started. Household profiles, shelters and family reports are kept.
        </p>
        <p className="small muted">
          {isDemoMode
            ? 'This changes the demo incident record, not just this browser. To restore the local demo scenario instead, close this and use Reset demo in the main menu.'
            : 'This changes the incident record for every operator. It is not the same as resetting the browser demo.'}
        </p>
        {phase === 'unavailable' && <p className="notice notice-error" role="alert">{STATUS_UNAVAILABLE}</p>}
        {phase === 'peace' && <p className="notice notice-error" role="alert">No evacuation is active.</p>}
        {error && <p className="notice notice-error" role="alert">{error}</p>}
        <div className="hx-form-actions">
          <button type="button" className="btn" onClick={() => onClose(false)} disabled={pending}>Cancel</button>
          <button type="button" className="btn btn-primary" onClick={confirm} disabled={pending || !canReset}>
            {pending ? 'Ending evacuation…' : phase === 'unavailable' ? 'Status unavailable' : canReset ? 'End evacuation' : 'Checking status…'}
          </button>
        </div>
      </div>
    </Modal>
  )
}

// Resetting the demo clears only this browser's saved overlay, but that is easy
// to confuse with ending the incident, so disclose the scope before clearing it.
export function ResetDemoDialog({ onClose }: { onClose: () => void }) {
  const { resetDemo } = useAuth()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function confirm() {
    setPending(true)
    setError(null)
    try {
      await resetDemo()
      onClose()
    } catch (err) {
      setError(errorMessage(err))
      setPending(false)
    }
  }

  return (
    <Modal title="Reset demo" onClose={() => !pending && onClose()}>
      <div className="hx-form">
        <p>
          Restores this browser to the demo's starting scenario. It removes demo changes saved
          in this browser, including any initiation, stop and family-report actions you made.
          The shared demo database and anything already sent to families are not changed.
        </p>
        {error && <p className="notice notice-error" role="alert">{error}</p>}
        <div className="hx-form-actions">
          <button type="button" className="btn" onClick={onClose} disabled={pending}>Cancel</button>
          <button type="button" className="btn btn-primary" onClick={confirm} disabled={pending}>
            {pending ? 'Resetting…' : 'Reset this browser'}
          </button>
        </div>
      </div>
    </Modal>
  )
}

import { useRef, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { useData } from '../data'
import type { HurricanePhaseState } from '../lib/hurricane'
import { errorMessage } from '../lib/ops'
import { Modal, statusFocusTarget } from './ui'

// null while the first status request is in flight; 'unavailable' when the
// latest request failed or finished without a usable status. Only a status
// object for the selected disaster can mean peace or active.
export function useHurricanePhase(): HurricanePhaseState | null {
  return useData().hurricanePhase
}

const STATUS_CHECKING = 'Hurricane status is still loading. Try again in a moment.'
const STATUS_UNAVAILABLE = 'Hurricane status is unavailable. Refresh the dashboard before changing the hurricane.'

export function InitiateHurricaneDialog({ onClose }: { onClose: () => void }) {
  const d = useData()
  const navigate = useNavigate()
  const phase = useHurricanePhase()
  const canInitiate = phase === 'peace'
  const [name, setName] = useState('Hurricane Delia')
  const [category, setCategory] = useState(4)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const succeeded = useRef(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!canInitiate) return setError(phase === 'unavailable' ? STATUS_UNAVAILABLE : STATUS_CHECKING)
    const trimmed = name.trim()
    if (!trimmed || trimmed.length > 60) return setError('Enter a hurricane name of 1 to 60 characters.')
    setPending(true)
    setError(null)
    try {
      await d.mutate((api, id) => api.initiateHurricane(id, { name: trimmed, category }))
      succeeded.current = true
      onClose()
      // Show the plan that was actually published, not the nearest-shelter
      // preview the operator may have been looking at before the order.
      navigate('/evacuation-preview', { state: { issuedAt: Date.now() } })
    } catch (err) {
      setError(errorMessage(err))
      setPending(false)
    }
  }

  return (
    <Modal title="Issue evacuation order" onClose={() => !pending && onClose()} returnFocus={() => succeeded.current ? statusFocusTarget() : null}>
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
        <p className="muted">
          This immediately broadcasts a critical evacuation instruction to every household and publishes the
          personalized shelter assignments. The dashboard switches to the published plan when the order succeeds.
        </p>
        {phase === 'unavailable' && <p className="notice notice-error" role="alert">{STATUS_UNAVAILABLE}</p>}
        {phase === 'active' && <p className="notice notice-error" role="alert">An evacuation order is already active.</p>}
        {error && <p className="notice notice-error" role="alert">{error}</p>}
        <div className="hx-form-actions">
          <button type="button" className="btn" onClick={onClose} disabled={pending}>Cancel</button>
          <button type="submit" className="btn btn-danger" disabled={pending || !canInitiate}>
            {pending ? 'Issuing order…' : phase === 'unavailable' ? 'Status unavailable' : canInitiate ? 'Issue order' : 'Checking status…'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

export function ResetHurricaneDialog({ onClose }: { onClose: () => void }) {
  const d = useData()
  const phase = useHurricanePhase()
  const canReset = phase === 'active'
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const succeeded = useRef(false)

  async function confirm() {
    if (!canReset) return setError(phase === 'unavailable' ? STATUS_UNAVAILABLE : 'No evacuation order is active.')
    setPending(true)
    setError(null)
    try {
      await d.mutate((api, id) => api.resetHurricane(id))
      succeeded.current = true
      onClose()
    } catch (err) {
      setError(errorMessage(err))
      setPending(false)
    }
  }

  return (
    <Modal title="End evacuation" onClose={() => !pending && onClose()} returnFocus={() => succeeded.current ? statusFocusTarget() : null}>
      <div className="hx-form">
        <p>
          This ends the evacuation, withdraws the evacuation broadcast and returns both views to the pre-order
          state. Household profiles, published assignments and shelter records stay on file.
        </p>
        {phase === 'unavailable' && <p className="notice notice-error" role="alert">{STATUS_UNAVAILABLE}</p>}
        {phase === 'peace' && <p className="notice notice-error" role="alert">No evacuation order is active.</p>}
        {error && <p className="notice notice-error" role="alert">{error}</p>}
        <div className="hx-form-actions">
          <button type="button" className="btn" onClick={onClose} disabled={pending}>Cancel</button>
          <button type="button" className="btn btn-primary" onClick={confirm} disabled={pending || !canReset}>
            {pending ? 'Ending evacuation…' : phase === 'unavailable' ? 'Status unavailable' : canReset ? 'End evacuation' : 'Checking status…'}
          </button>
        </div>
      </div>
    </Modal>
  )
}

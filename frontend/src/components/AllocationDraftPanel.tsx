import { useState } from 'react'
import { RefreshCw, Send, Trash2 } from 'lucide-react'
import { kmDelta, type AllocationDraft } from '../lib/allocation'

const MAX_LISTED_MOVES = 8

export default function AllocationDraftPanel({
  draft,
  shelterName,
  busy,
  stale,
  error,
  onRecompute,
  onDiscard,
  onPublish,
}: {
  draft: AllocationDraft
  shelterName: (id: string | null) => string
  busy: boolean
  stale: boolean
  error: string | null
  onRecompute: () => void
  onDiscard: () => void
  onPublish: () => Promise<void>
}) {
  const [confirming, setConfirming] = useState(false)
  const moves = draft.moves.slice(0, MAX_LISTED_MOVES)
  const extra = draft.moves.length - moves.length
  const publishDisabled = busy || stale

  return (
    <section className="hx-draft" aria-label="Proposed allocation changes">
      <div className="hx-draft-head">
        <h3>Proposed reallocation</h3>
        <span className="badge t-blue" title={draft.revision}>Draft {draft.revision.slice(0, 8)}</span>
      </div>
      <p className="small muted">
        This draft is not live. Publishing replaces the active plan and updates every household&rsquo;s instructions.
      </p>
      <p className="hx-draft-summary">
        <span><b>{draft.moves.length.toLocaleString()}</b> {draft.moves.length === 1 ? 'move' : 'moves'}</span>
        <span><b>{draft.unresolved_households.toLocaleString()}</b> unresolved</span>
        <span><b>{kmDelta(draft.mean_km_delta)}</b> mean travel</span>
      </p>

      {draft.unresolved_households > 0 && (
        <p className="hx-draft-warn" role="status">
          {draft.unresolved_households.toLocaleString()} {draft.unresolved_households === 1 ? 'household has' : 'households have'} no confirmed placement in this draft. Publishing keeps them flagged for intervention.
        </p>
      )}

      {draft.moves.length === 0 ? (
        <p className="muted">No household moves are needed in this draft.</p>
      ) : (
        <ol className="hx-move-list" aria-label="Households moved by this draft">
          {moves.map((move) => (
            <li key={move.family_id}>
              <span className="who">Family {move.family_id}</span>
              <span className="route">
                {shelterName(move.from_shelter_id)} <span aria-hidden="true">→</span><span className="sr-only"> to </span> {shelterName(move.to_shelter_id)}
              </span>
            </li>
          ))}
        </ol>
      )}
      {extra > 0 && <p className="small muted">and {extra.toLocaleString()} more {extra === 1 ? 'move' : 'moves'}.</p>}

      {stale && (
        <p className="notice notice-error" role="alert">
          Shelter details changed after this draft was computed. Recompute before publishing.
        </p>
      )}
      {error && <p className="notice notice-error" role="alert">{error}</p>}

      {confirming ? (
        <div className="hx-publish-confirm" role="group" aria-label="Confirm publishing">
          <p>
            Publish these changes? The live plan and resident instructions update immediately. The current plan stays live until you confirm.
          </p>
          <div className="hx-form-actions">
            <button type="button" className="btn" onClick={() => setConfirming(false)} disabled={busy}>Keep draft</button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={publishDisabled}
              onClick={() => { setConfirming(false); void onPublish() }}
            >
              {busy ? 'Publishing…' : 'Publish now'}
            </button>
          </div>
        </div>
      ) : (
        <div className="hx-form-actions hx-draft-actions">
          <button type="button" className="btn btn-ghost" onClick={onRecompute} disabled={busy}>
            <RefreshCw size={13} /> Recompute
          </button>
          <button type="button" className="btn" onClick={onDiscard} disabled={busy}>
            <Trash2 size={13} /> Discard
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={publishDisabled}
            onClick={() => setConfirming(true)}
          >
            <Send size={13} /> {stale ? 'Recompute first' : 'Publish plan'}
          </button>
        </div>
      )}
    </section>
  )
}

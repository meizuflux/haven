import { useRef, useState } from 'react'
import { Check, RotateCcw } from 'lucide-react'
import type { Report, ReportStatus } from '../api/types'
import { useData } from '../data'
import { announce, errorMessage } from '../lib/ops'

// Resolve or reopen a family report. Resolved reports drop out of
// the open help-request counts and the "Needs action" list, so success also
// announces itself and moves focus to the next item (or the list heading).
export default function ReportActions({ report, fallbackFocusId = 'hx-queue-heading' }: {
  report: Report
  compact?: boolean
  fallbackFocusId?: string
}) {
  const d = useData()
  const [busy, setBusy] = useState<ReportStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const button = useRef<HTMLButtonElement>(null)

  const moveFocusAfterRemoval = () => {
    const item = button.current?.closest('li, article')
    if (!item) return
    const next = item.nextElementSibling?.querySelector<HTMLElement>('button, a')
    const prev = item.previousElementSibling?.querySelector<HTMLElement>('button, a')
    const fallback = document.getElementById(fallbackFocusId)
    ;(next || prev || fallback)?.focus()
  }

  const set = async (status: ReportStatus) => {
    setBusy(status)
    setError(null)
    try {
      await d.mutate((client) => client.updateReport(report.id, { status }))
      if (status === 'resolved') {
        announce(`Report resolved. It now appears under Family reports, Resolved.`)
        moveFocusAfterRemoval()
      } else {
        announce('Report reopened.')
      }
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(null)
    }
  }

  return (
    <>
      {report.status !== 'resolved' ? (
        <button ref={button} className="btn btn-sm btn-resolve" disabled={!!busy} onClick={() => set('resolved')}>
          <Check size={13} aria-hidden="true" /> {busy === 'resolved' ? 'Saving…' : 'Resolve'}
        </button>
      ) : (
        <button ref={button} className="btn btn-sm" disabled={!!busy} onClick={() => set('received')}>
          <RotateCcw size={13} aria-hidden="true" /> {busy === 'received' ? 'Saving…' : 'Reopen'}
        </button>
      )}
      {error && <span className="small" style={{ color: 'var(--red)' }} role="alert">{error}</span>}
    </>
  )
}

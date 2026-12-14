import { useRef, useState } from 'react'
import { Check, CheckCheck, RotateCcw } from 'lucide-react'
import type { Report, ReportStatus } from '../api/types'
import { useData } from '../data'
import { errorMessage, reportActions } from '../lib/ops'
import { announce } from './ui'

// Acknowledge, resolve or reopen a family report. Each action is an explicit
// status change, so received, acknowledged and resolved stay distinguishable.
// Successful actions announce themselves, and a report that leaves the current
// list moves focus to the next item (or the list heading).
export default function ReportActions({ report, compact = false, fallbackFocusId }: {
  report: Report
  compact?: boolean
  fallbackFocusId?: string
}) {
  const d = useData()
  const [busy, setBusy] = useState<ReportStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const states = reportActions(report.status)
  const size = compact ? 'btn btn-sm' : 'btn'

  const moveFocusAfterRemoval = () => {
    const item = button.current?.closest('li, article')
    if (!item) return
    const next = item.nextElementSibling?.querySelector<HTMLElement>('button:not([disabled]), a[href]')
    const prev = item.previousElementSibling?.querySelector<HTMLElement>('button:not([disabled]), a[href]')
    // Refresh after a mutation is asynchronous, so wait for the list to settle
    // and only move focus when this report actually left it.
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (item.isConnected) return
        const fallback = (fallbackFocusId && document.getElementById(fallbackFocusId))
          || document.querySelector<HTMLElement>('.hx-content h1, .hx-head h1')
        ;(next || prev || fallback)?.focus()
      })
    })
  }

  const set = async (status: ReportStatus) => {
    setBusy(status)
    setError(null)
    try {
      await d.mutate((client) => client.updateReport(report.id, { status }))
      if (status === 'resolved') {
        announce('Report resolved. It now appears under Family reports, Resolved.')
      } else if (status === 'acknowledged') {
        announce('Report acknowledged.')
      } else {
        announce('Report reopened.')
      }
      moveFocusAfterRemoval()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(null)
    }
  }

  return (
    <>
      {states.acknowledge && (
        <button ref={button} className={size} disabled={!!busy} onClick={() => set('acknowledged')}>
          <CheckCheck size={13} aria-hidden="true" /> {busy === 'acknowledged' ? 'Saving…' : 'Acknowledge'}
        </button>
      )}
      {states.resolve && (
        <button ref={button} className={`${size} btn-resolve`} disabled={!!busy} onClick={() => set('resolved')}>
          <Check size={13} aria-hidden="true" /> {busy === 'resolved' ? 'Saving…' : 'Resolve'}
        </button>
      )}
      {states.reopen && (
        <button ref={button} className={size} disabled={!!busy} onClick={() => set('received')}>
          <RotateCcw size={13} aria-hidden="true" /> {busy === 'received' ? 'Saving…' : 'Reopen'}
        </button>
      )}
      {error && <span className="small" style={{ color: 'var(--red)' }} role="alert">{error}</span>}
    </>
  )
}

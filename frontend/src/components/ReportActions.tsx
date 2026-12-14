import { useState } from 'react'
import { Check, CheckCheck, RotateCcw } from 'lucide-react'
import type { Report, ReportStatus } from '../api/types'
import { useData } from '../data'
import { errorMessage, reportActions } from '../lib/ops'

// Acknowledge, resolve or reopen a family report. Each action is an explicit
// status change, so received, acknowledged and resolved stay distinguishable.
export default function ReportActions({ report, compact = false }: { report: Report; compact?: boolean }) {
  const d = useData()
  const [busy, setBusy] = useState<ReportStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const states = reportActions(report.status)
  const size = compact ? 'btn btn-sm' : 'btn'

  const set = async (status: ReportStatus) => {
    setBusy(status)
    setError(null)
    try {
      await d.mutate((client) => client.updateReport(report.id, { status }))
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(null)
    }
  }

  return (
    <>
      {states.acknowledge && (
        <button className={size} disabled={!!busy} onClick={() => set('acknowledged')}>
          <CheckCheck size={13} aria-hidden="true" /> {busy === 'acknowledged' ? 'Saving…' : 'Acknowledge'}
        </button>
      )}
      {states.resolve && (
        <button className={`${size} btn-resolve`} disabled={!!busy} onClick={() => set('resolved')}>
          <Check size={13} aria-hidden="true" /> {busy === 'resolved' ? 'Saving…' : 'Resolve'}
        </button>
      )}
      {states.reopen && (
        <button className={size} disabled={!!busy} onClick={() => set('received')}>
          <RotateCcw size={13} aria-hidden="true" /> {busy === 'received' ? 'Saving…' : 'Reopen'}
        </button>
      )}
      {error && <span className="small" style={{ color: 'var(--red)' }} role="alert">{error}</span>}
    </>
  )
}

import { useState } from 'react'
import { Check, CheckCheck, RotateCcw } from 'lucide-react'
import type { Report, ReportStatus } from '../api/types'
import { useData } from '../data'
import { errorMessage, reportActions } from '../lib/ops'
import { announce } from './ui'

const FOCUSABLE = 'button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
const FOCUS_RESTORE_TIMEOUT_MS = 10_000

// Mutations refresh in the background, so the button (or whole row) can leave
// the DOM either before or after mutate() resolves. Capture where focus should
// go up front and watch the stable page root until that removal happens.
function prepareFocusRestore(clicked: HTMLButtonElement, fallbackFocusId?: string) {
  const item = clicked.closest('li, article')
  const nextItem = item?.nextElementSibling ?? null
  const prevItem = item?.previousElementSibling ?? null
  const root = clicked.closest('.hx-content') ?? item?.parentElement ?? document.body
  const itemActions = item ? [...item.querySelectorAll<HTMLElement>(FOCUSABLE)] : []
  const at = itemActions.indexOf(clicked)
  const nextAction = at >= 0 ? itemActions[at + 1] : null
  const prevAction = at >= 0 ? itemActions[at - 1] : null

  let observer: MutationObserver | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let outcome: 'pending' | 'success' | 'failed' = 'pending'
  let restored = false
  let active = true

  const stop = () => {
    active = false
    observer?.disconnect()
    observer = null
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    document.removeEventListener('focusin', onFocusIn, true)
  }

  const usable = (el: HTMLElement | null): el is HTMLElement =>
    !!el && el.isConnected && !el.hasAttribute('disabled') && el.getAttribute('aria-hidden') !== 'true'

  const focusIn = (scope: Element | null) => {
    if (!scope?.isConnected) return null
    return [...scope.querySelectorAll<HTMLElement>(FOCUSABLE)].find((el) => el !== clicked && usable(el)) ?? null
  }

  const firstButton = (scope: Element | null) => {
    if (!scope?.isConnected) return null
    return [...scope.querySelectorAll<HTMLElement>('button')].find((el) => el !== clicked && usable(el)) ?? null
  }

  const heading = () => {
    const byId = fallbackFocusId ? document.getElementById(fallbackFocusId) : null
    if (usable(byId)) return byId
    const found = document.querySelector<HTMLElement>('.hx-content h1, .hx-head h1')
    if (!usable(found)) return null
    if (!found.hasAttribute('tabindex')) found.tabIndex = -1
    return found
  }

  const main = () => {
    const found = document.querySelector<HTMLElement>('.hx-content main, main.hx-content, .hx-content')
    if (found && !found.hasAttribute('tabindex')) found.tabIndex = -1
    return found
  }

  const restore = () => {
    if (restored) return
    restored = true
    stop()
    const target = (item?.isConnected
      // An acknowledge button can disappear while its row stays (and a resolve
      // or reopen button may replace it), so prefer a relative action, then any
      // remaining button in the row.
      ? [nextAction, firstButton(item), prevAction].find(usable)
      : focusIn(nextItem) || focusIn(prevItem))
      || heading()
      || main()
    target?.focus()
  }

  // The row survived, but its replacement buttons are still disabled while the
  // mutation settles. Wait for the observer to see them enabled.
  const awaitingAction = () => {
    if (!item?.isConnected) return false
    const buttons = [...item.querySelectorAll<HTMLButtonElement>('button')]
    return buttons.some((b) => b.hasAttribute('disabled'))
      && !buttons.some((b) => b.isConnected && !b.hasAttribute('disabled'))
  }

  const check = () => {
    if (!active) return
    if (outcome === 'failed') {
      stop()
      return
    }
    if (item?.isConnected && clicked.isConnected) return
    if (movedFocus()) {
      stop()
      return
    }
    if (outcome === 'success' && !awaitingAction()) restore()
  }

  // A person who tabs or clicks elsewhere owns focus now; never pull it back.
  const movedFocus = () => {
    const active = document.activeElement as HTMLElement | null
    return !!active && active !== clicked && active !== document.body && active !== document.documentElement
  }

  function onFocusIn(event: FocusEvent) {
    if (event.target !== clicked) stop()
  }

  if (typeof MutationObserver !== 'undefined') {
    observer = new MutationObserver(check)
    observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] })
    timer = setTimeout(stop, FOCUS_RESTORE_TIMEOUT_MS)
    document.addEventListener('focusin', onFocusIn, true)
  }

  return {
    done(success: boolean) {
      if (!success) {
        outcome = 'failed'
        stop()
        return
      }
      outcome = 'success'
      // If nothing was removed yet, the observer keeps waiting for the refresh.
      check()
    },
  }
}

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
  const states = reportActions(report.status)
  const size = compact ? 'btn btn-sm' : 'btn'

  const set = async (status: ReportStatus, clicked: HTMLButtonElement) => {
    setBusy(status)
    setError(null)
    const restore = prepareFocusRestore(clicked, fallbackFocusId)
    try {
      await d.mutate((client) => client.updateReport(report.id, { status }))
      if (status === 'resolved') {
        announce('Report resolved. It now appears under Family reports, Resolved.')
      } else if (status === 'acknowledged') {
        announce('Report acknowledged.')
      } else {
        announce('Report reopened.')
      }
      restore.done(true)
    } catch (e) {
      setError(errorMessage(e))
      restore.done(false)
    } finally {
      setBusy(null)
    }
  }

  return (
    <>
      {states.acknowledge && (
        <button className={size} disabled={!!busy} onClick={(e) => set('acknowledged', e.currentTarget)}>
          <CheckCheck size={13} aria-hidden="true" /> {busy === 'acknowledged' ? 'Saving…' : 'Acknowledge'}
        </button>
      )}
      {states.resolve && (
        <button className={`${size} btn-resolve`} disabled={!!busy} onClick={(e) => set('resolved', e.currentTarget)}>
          <Check size={13} aria-hidden="true" /> {busy === 'resolved' ? 'Saving…' : 'Resolve'}
        </button>
      )}
      {states.reopen && (
        <button className={size} disabled={!!busy} onClick={(e) => set('received', e.currentTarget)}>
          <RotateCcw size={13} aria-hidden="true" /> {busy === 'received' ? 'Saving…' : 'Reopen'}
        </button>
      )}
      {error && <span className="small" style={{ color: 'var(--red)' }} role="alert">{error}</span>}
    </>
  )
}

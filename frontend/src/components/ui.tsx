import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { api } from '../api'
import type { Family } from '../api/types'
import type { ShelterLevel } from '../lib/format'
import { errorMessage, loadAllFamilies } from '../lib/ops'

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

// Inert every sibling of the dialog so background links and buttons leave both
// the Tab order and the accessibility tree while the dialog is open.
function inertBackground(dialog: HTMLElement | null) {
  if (!dialog) return () => {}
  const backdrop = dialog.closest<HTMLElement>('.hx-modal-back')
  const host = dialog.closest<HTMLElement>('.hx') || document.body
  const changed: HTMLElement[] = []
  // Inert every sibling on the path from the backdrop up to the app root, so a
  // dialog opened from inside a page also silences that page's background.
  let node: HTMLElement | null = backdrop ?? dialog
  while (node && node !== host && node.parentElement) {
    for (const child of Array.from(node.parentElement.children)) {
      if (child === node) continue
      const el = child as HTMLElement & { inert?: boolean }
      if (el.inert) continue
      el.inert = true
      changed.push(el)
    }
    node = node.parentElement
  }
  return () => changed.forEach((el) => { (el as HTMLElement & { inert?: boolean }).inert = false })
}

type ModalProps = {
  title: string
  onClose: () => void
  children: ReactNode
  wide?: boolean
  /** Where focus should land on close when the invoking control no longer exists. */
  returnFocus?: () => HTMLElement | null
}

export function Modal({ title, onClose, children, wide, returnFocus }: ModalProps) {
  const ref = useRef<HTMLDivElement>(null)
  const titleId = useId()
  const close = useRef(onClose)
  close.current = onClose
  const finalFocus = useRef(returnFocus)
  finalFocus.current = returnFocus

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const dialog = ref.current
    const restoreBackground = inertBackground(dialog)
    const focusables = () => Array.from(dialog?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        close.current()
        return
      }
      if (e.key !== 'Tab') return
      const items = focusables()
      if (!items.length) return e.preventDefault()
      const first = items[0]
      const last = items[items.length - 1]
      if (e.shiftKey && (document.activeElement === first || !dialog?.contains(document.activeElement))) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKey)
    dialog?.querySelector<HTMLElement>('input, select, textarea, button:not(.icon-btn)')?.focus()
    return () => {
      document.removeEventListener('keydown', onKey)
      restoreBackground()
      const target = finalFocus.current?.()
      if (target?.isConnected) target.focus()
      else if (opener?.isConnected) opener.focus()
    }
  }, [])

  return (
    <div className="hx-modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`hx-modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby={titleId} ref={ref}>
        <div className="hx-modal-head">
          <h2 id={titleId}>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><X size={18} /></button>
        </div>
        {children}
      </div>
    </div>
  )
}

export function Head({ title, sub, children }: { title: string; sub?: string; children?: ReactNode }) {
  return (
    <div className="hx-head">
      <div>
        <h1 tabIndex={-1}>{title}</h1>
        {sub && <p>{sub}</p>}
      </div>
      {children && <div className="actions">{children}</div>}
    </div>
  )
}

export type SegOption<T extends string> = readonly [value: T, label: string, className?: string, count?: number]

export function Seg<T extends string>({ value, options, onChange, label, className = '' }: {
  value: T
  options: readonly SegOption<T>[]
  onChange: (value: T) => void
  label: string
  className?: string
}) {
  return (
    <div className={`seg ${className}`} role="radiogroup" aria-label={label}>
      {options.map(([v, text, cls = '', count]) => (
        <button type="button" key={v} role="radio" aria-checked={value === v} className={cls} onClick={() => onChange(v)}>
          {text}
          {count != null && <span className="count">{count}</span>}
        </button>
      ))}
    </div>
  )
}

export function Meter({ value, level, thin }: { value: number; level?: ShelterLevel; thin?: boolean }) {
  return (
    <div className={`meter ${thin ? 'thin' : ''}`} aria-hidden="true">
      <i className={level ? `lvl-${level}` : ''} style={{ width: `${Math.round(Math.min(1, Math.max(0, value)) * 100)}%` }} />
    </div>
  )
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>
}

// Every family in the hurricane for the map layer, refreshed every 12 s while shown.
export function useAllFamilies(disasterId: string | null, enabled = true) {
  const [families, setFamilies] = useState<Family[]>([])
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let active = true
    let loading = false
    setFamilies([])
    setError(null)
    if (!disasterId || !enabled) return () => { active = false }
    const load = async () => {
      if (loading) return
      loading = true
      try {
        const all = await loadAllFamilies(api, disasterId)
        if (active) { setFamilies(all); setError(null) }
      } catch (e) {
        if (active) setError(errorMessage(e))
      } finally {
        loading = false
      }
    }
    load()
    const t = setInterval(load, 12_000)
    return () => { active = false; clearInterval(t) }
  }, [disasterId, enabled])
  return { families, error }
}

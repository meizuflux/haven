import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { ExternalLink, X } from 'lucide-react'
import { api } from '../api'
import type { Family } from '../api/types'
import { isDemoMode } from '../demo/mode'
import type { ShelterLevel } from '../lib/format'
import { errorMessage, loadAllFamilies } from '../lib/ops'

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close.current()
    document.addEventListener('keydown', onKey)
    ref.current?.querySelector<HTMLElement>('input, select, textarea, button:not(.icon-btn)')?.focus()
    return () => {
      document.removeEventListener('keydown', onKey)
      if (previous?.isConnected) requestAnimationFrame(() => previous.focus())
    }
  }, [])
  return (
    <div className="hx-modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`hx-modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} ref={ref}>
        <div className="hx-modal-head">
          <h2>{title}</h2>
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
        <h1>{title}</h1>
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
  const buttons = useRef<(HTMLButtonElement | null)[]>([])

  const move = (from: number, delta: number) => {
    if (!options.length) return
    const next = (from + delta + options.length) % options.length
    onChange(options[next][0])
    buttons.current[next]?.focus()
  }

  const onKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      event.preventDefault()
      move(index, 1)
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      event.preventDefault()
      move(index, -1)
    } else if (event.key === 'Home') {
      event.preventDefault()
      onChange(options[0][0])
      buttons.current[0]?.focus()
    } else if (event.key === 'End') {
      event.preventDefault()
      const last = options.length - 1
      onChange(options[last][0])
      buttons.current[last]?.focus()
    }
  }

  return (
    <div className={`seg ${className}`} role="radiogroup" aria-label={label}>
      {options.map(([v, text, cls = '', count], index) => (
        <button
          type="button"
          key={v}
          role="radio"
          aria-checked={value === v}
          tabIndex={value === v ? 0 : -1}
          className={cls}
          ref={(node) => { buttons.current[index] = node }}
          onKeyDown={(event) => onKeyDown(event, index)}
          onClick={() => onChange(v)}
        >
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

// The demo shell owns the operator/resident switch. Navigate the top document so
// the switch reflects the resident tab; the live build opens the resident web
// export in a new tab instead.
export function ResidentViewLink({ label = 'Open resident view' }: { label?: string }) {
  const href = isDemoMode ? '/demo/resident' : '/resident/'
  return (
    <a
      className="btn btn-sm"
      href={href}
      target={isDemoMode ? '_top' : '_blank'}
      rel="noreferrer"
    >
      {label} <ExternalLink size={12} aria-hidden="true" />
    </a>
  )
}

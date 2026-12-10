'use client'

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import styles from './WeekDeadlineBadge.module.css'

export type WeekDeadline = { key: string; name: string; board: string; date: string }
const dateLabel = new Intl.DateTimeFormat('nl-NL', { weekday: 'short', day: 'numeric', month: 'short' })

export default function WeekDeadlineBadge({ entries }: { entries: WeekDeadline[] }) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [mode, setMode] = useState<'closed' | 'peek' | 'pinned'>('closed')
  const open = mode !== 'closed'
  const cancelTimer = useCallback(() => { if (timer.current) clearTimeout(timer.current) }, [])
  useEffect(() => cancelTimer, [cancelTimer])
  function peek() {
    cancelTimer()
    setMode(m => m === 'closed' ? 'peek' : m)
  }
  function leave() {
    cancelTimer()
    timer.current = setTimeout(() => setMode(m => m === 'peek' ? 'closed' : m), 180)
  }
  useLayoutEffect(() => {
    if (!open) return
    function place() {
      if (!trigger.current || !panel.current) return
      const r = trigger.current.getBoundingClientRect(), p = panel.current
      p.style.left = Math.max(8, Math.min(innerWidth - p.offsetWidth - 8, r.left + (r.width - p.offsetWidth) / 2)) + 'px'
      p.style.top = (r.bottom + 6 + p.offsetHeight <= innerHeight - 8 ? r.bottom + 6 : Math.max(8, r.top - p.offsetHeight - 6)) + 'px'
    }
    function outside(e: PointerEvent) {
      if (!trigger.current?.contains(e.target as Node) && !panel.current?.contains(e.target as Node)) setMode('closed')
    }
    function escape(e: KeyboardEvent) { if (e.key === 'Escape') setMode('closed') }
    place()
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [open, entries])
  return <>
    <button ref={trigger} type="button" className={styles.badge} aria-expanded={open} aria-controls={open ? id : undefined}
      onPointerEnter={e => { if (e.pointerType === 'mouse') peek() }} onPointerLeave={leave}
      onFocus={e => { if (e.currentTarget.matches(':focus-visible')) peek() }} onBlur={leave}
      onClick={() => { cancelTimer(); setMode(m => m === 'pinned' ? 'closed' : 'pinned') }}>
      <strong>{entries.length}</strong> {entries.length === 1 ? 'deadline' : 'deadlines'}
    </button>
    {open && createPortal(<div id={id} ref={panel} role="region" aria-label="Deadlines deze week" className={styles.card}
      onPointerEnter={cancelTimer} onPointerLeave={leave}>
      <strong className={styles.title}>Deadlines deze week</strong>
      {entries.length ? <ul>{entries.map(entry => <li key={entry.key}>
        <div><strong>{entry.name}</strong><small>{entry.board}</small></div>
        <time dateTime={entry.date}>{dateLabel.format(new Date(entry.date + 'T12:00:00'))}</time>
      </li>)}</ul> : <p>Geen deadlines deze week.</p>}
    </div>, document.body)}
  </>
}

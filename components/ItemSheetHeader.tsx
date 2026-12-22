'use client'

import { useRef, type ReactNode, type PointerEvent } from 'react'
import styles from './ItemDetail.module.css'

// Keep dragging on the header separate from scrolling through comments and fields.
export function ItemSheetHeader({ mobile, onClose, children }: {
  mobile: boolean; onClose: () => void; children: ReactNode
}) {
  const start = useRef<{ id: number; x: number; y: number; time: number } | null>(null)
  const dragged = useRef(false)
  if (!mobile) return <>{children}</>

  function move(e: PointerEvent<HTMLDivElement>) {
    const origin = start.current
    if (!origin || origin.id !== e.pointerId) return
    const distance = Math.max(0, e.clientY - origin.y)
    if (!dragged.current) {
      if (distance < 7 || distance < Math.abs(e.clientX - origin.x)) return
      e.currentTarget.setPointerCapture(e.pointerId)
      dragged.current = true
    }
    e.currentTarget.parentElement!.style.transform = `translateY(${distance}px)`
  }

  function finish(e: PointerEvent<HTMLDivElement>) {
    const origin = start.current
    if (!origin || origin.id !== e.pointerId) return
    start.current = null
    if (!dragged.current) return
    const sheet = e.currentTarget.parentElement!
    const distance = e.clientY - origin.y
    const dismiss = e.type === 'pointerup' && (distance >= 80 ||
      (distance >= 36 && distance > (e.timeStamp - origin.time) * 0.55))
    const from = sheet.style.transform
    sheet.style.transform = ''
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      if (dismiss) onClose()
      return
    }
    const animation = sheet.animate([{ transform: from }, { transform: dismiss ? 'translateY(100%)' : 'translateY(0)' }],
      { duration: dismiss ? 170 : 140, easing: 'ease-out' })
    if (dismiss) animation.onfinish = onClose
  }

  return <div className={styles.sheetHeader}
    onPointerDown={e => {
      if (!e.isPrimary || e.button !== 0) return
      dragged.current = false
      if ((e.target as Element).closest('input, textarea, select')) return
      start.current = { id: e.pointerId, x: e.clientX, y: e.clientY, time: e.timeStamp }
    }}
    onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
    onClickCapture={e => {
      if (dragged.current && e.detail) { e.preventDefault(); e.stopPropagation() }
    }}>
    <div aria-hidden className={styles.grip} />
    {children}
  </div>
}

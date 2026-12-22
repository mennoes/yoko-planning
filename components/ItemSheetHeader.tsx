'use client'

import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { bindItemSwipe } from '@/lib/itemSwipe'
import styles from './ItemDetail.module.css'

export function ItemSheetHeader({ mobile, onClose, children }: {
  mobile: boolean; onClose: () => void; children: ReactNode
}) {
  const header = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  useLayoutEffect(() => { close.current = onClose }, [onClose])
  useLayoutEffect(() => {
    if (mobile && header.current) return bindItemSwipe(header.current, () => close.current())
  }, [mobile])

  if (!mobile) return <>{children}</>
  return <div ref={header} className={styles.sheetHeader}>
    <div aria-hidden className={styles.grip} />
    {children}
  </div>
}

'use client'

import { useEffect, useRef, useState } from 'react'
import { IconRefresh } from './Icon'
import { hasPendingUserBoardEdits } from '@/lib/boardStore'

const threshold = 82

export function HomePullRefresh() {
  const marker = useRef<HTMLDivElement>(null)
  const [distance, setDistance] = useState(0)
  useEffect(() => {
    const main = marker.current?.closest('main')
    if (!main) return
    let origin: Touch | undefined
    let pulling = false
    let armed = false
    function cancel() {
      origin = undefined
      if (pulling) setDistance(0)
      pulling = armed = false
    }
    function start(e: TouchEvent) {
      cancel()
      if (e.touches.length !== 1 || main!.scrollTop > 0 || !(e.target instanceof Element)) return
      if (e.target.closest('input,textarea,select,[contenteditable=true],[role=dialog],dialog')) return
      for (let node = e.target; node && node !== main; node = node.parentElement!) {
        if (node.scrollHeight > node.clientHeight && /auto|scroll/.test(getComputedStyle(node).overflowY)) return
      }
      origin = e.touches[0]
    }
    function move(e: TouchEvent) {
      if (!origin) return
      if (e.touches.length !== 1 || main!.scrollTop > 0 || !e.cancelable) return cancel()
      const dx = Math.abs(e.touches[0].clientX - origin.clientX)
      const dy = e.touches[0].clientY - origin.clientY
      if (!pulling && Math.max(dx, Math.abs(dy)) < 5) return
      if (dy <= dx * 1.4) return cancel()
      e.preventDefault()
      pulling = true
      armed = dy >= threshold
      setDistance(Math.min(dy, threshold))
    }
    function end() {
      const reload = armed && main!.scrollTop <= 0
      cancel()
      if (reload && !hasPendingUserBoardEdits()) window.location.reload()
    }
    main.addEventListener('touchstart', start, { passive:true })
    main.addEventListener('touchmove', move, { passive:false })
    main.addEventListener('touchend', end)
    main.addEventListener('touchcancel', cancel)
    return () => {
      main.removeEventListener('touchstart', start)
      main.removeEventListener('touchmove', move)
      main.removeEventListener('touchend', end)
      main.removeEventListener('touchcancel', cancel)
    }
  }, [])

  return <div ref={marker} role="status" style={{position:'absolute',top:0,left:0,right:0,zIndex:40,pointerEvents:'none',display:'flex',justifyContent:'center'}}>
    {distance > 0 && <div style={{display:'flex',alignItems:'center',gap:8,background:'var(--bg-card)',color:'var(--text-primary)',
      border:'1px solid var(--border-light)',borderRadius:24,padding:'8px 14px',fontSize:14,boxShadow:'0 3px 14px #0002',
      transform:'translateY(' + (distance * 0.75 - 38) + 'px)'}}>
      <span style={{display:'flex',transform:'rotate(' + distance * 3 + 'deg)'}}><IconRefresh size={16}/></span>
      {hasPendingUserBoardEdits() ? 'Wijzigingen worden opgeslagen…' : distance >= threshold ? 'Laat los om te vernieuwen' : 'Trek omlaag'}
    </div>}
  </div>
}

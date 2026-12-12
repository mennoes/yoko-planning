'use client'

import { useEffect, useRef, useState } from 'react'
import { IconRefresh } from './Icon'
import { hasPendingUserBoardEdits } from '@/lib/boardStore'

const threshold = 70

export function refreshHome() {
  if (hasPendingUserBoardEdits()) {
    window.alert('Wijzigingen worden nog opgeslagen. Probeer het zo opnieuw.')
    return
  }
  if (!navigator.onLine) {
    window.alert('Je bent offline. Vernieuw zodra je weer verbinding hebt.')
    return
  }
  window.location.reload()
}

export function HomePullRefresh() {
  const marker = useRef<HTMLDivElement>(null)
  const [distance, setDistance] = useState(0)
  useEffect(() => {
    const main = marker.current?.closest('main')
    if (!main) return
    let origin: { x:number; y:number } | undefined
    let pulling = false
    let armed = false
    function cancel() {
      origin = undefined
      if (pulling) setDistance(0)
      pulling = armed = false
    }
    function start(e: TouchEvent) {
      cancel()
      if (e.touches.length !== 1 || main!.scrollTop > 1 || !(e.target instanceof Element)) return
      if (e.target.closest('input,textarea,select,[contenteditable=true],[role=dialog],dialog')) return
      for (let node = e.target; node && node !== main; node = node.parentElement!) {
        // A gesture begun inside a scrolled feed belongs to that feed until
        // release. At its top there is nothing above it, so Home can refresh.
        if (node.scrollTop > 1 && /auto|scroll/.test(getComputedStyle(node).overflowY)) return
      }
      origin = { x:e.touches[0].clientX, y:e.touches[0].clientY }
    }
    function move(e: TouchEvent) {
      if (!origin) return
      if (e.touches.length !== 1 || main!.scrollTop > 1) return cancel()
      const dx = Math.abs(e.touches[0].clientX - origin.x)
      const dy = e.touches[0].clientY - origin.y
      if (!pulling && Math.max(dx, Math.abs(dy)) < 5) return
      if (dy <= dx * 1.4) return cancel()
      if (e.cancelable) e.preventDefault()
      pulling = true
      armed = dy >= threshold
      setDistance(Math.min(dy, threshold))
    }
    function end() {
      const reload = armed && main!.scrollTop <= 1
      cancel()
      if (reload) refreshHome()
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

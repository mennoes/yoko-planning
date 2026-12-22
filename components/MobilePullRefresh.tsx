'use client'

import { useEffect, useRef, useState } from 'react'
import { bindPullRefresh, threshold } from '@/lib/pullRefresh'
import { IconRefresh } from './Icon'
import { hasPendingUserBoardEdits } from '@/lib/boardStore'

export function refreshPage() {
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

export function MobilePullRefresh() {
  const marker = useRef<HTMLDivElement>(null)
  const [distance, setDistance] = useState(0)
  useEffect(() => {
    const main = marker.current?.closest('main')
    if (main) return bindPullRefresh(main, setDistance, refreshPage)
  }, [])

  return <div ref={marker} role="status" style={{position:'fixed',top:'env(safe-area-inset-top, 0px)',left:0,right:0,zIndex:8500,pointerEvents:'none',display:'flex',justifyContent:'center'}}>
    {distance > 0 && <div style={{display:'flex',alignItems:'center',gap:8,background:'var(--bg-card)',color:'var(--text-primary)',
      border:'1px solid var(--border-light)',borderRadius:24,padding:'8px 14px',fontSize:14,boxShadow:'0 3px 14px #0002',
      transform:'translateY(' + (distance - 32) + 'px)'}}>
      <span style={{display:'flex',transform:'rotate(' + distance * 3 + 'deg)'}}><IconRefresh size={16}/></span>
      {hasPendingUserBoardEdits() ? 'Wijzigingen worden opgeslagen…' : distance >= threshold ? 'Laat los om te vernieuwen' : 'Trek omlaag'}
    </div>}
  </div>
}

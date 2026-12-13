'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { createPortal } from 'react-dom'
import { useProfile } from './ProfileContext'
import { useTeamPhotos } from './TeamPhotosContext'
import { IconBell } from './Icon'
import { studio, type ExportReview } from '@/lib/studioClient'
import { scheduleStories } from '@/lib/storySchedule'
import { dropboxPath } from '@/lib/renderStories'
import { supabase } from '@/lib/supabase'
import teamData from '@/data/team.json'
import {
  loadNotifications, markAllRead, markRead, deleteAll, onNotificationsChange,
  subscribeRemoteNotifications, type Notification,
} from '@/lib/notificationsStore'

function fmtRelative(iso: string): string {
  const diff = Math.floor((Date.now() - new Date(iso).getTime()) / 60000)
  if (diff < 1)    return 'zojuist'
  if (diff < 60)   return `${diff}m`
  if (diff < 1440) return `${Math.floor(diff / 60)}u`
  return `${Math.floor(diff / 1440)}d`
}

function actorName(actorId: string | null): string {
  // null = systeem-melding (bv. auto-overdue waarschuwing). 'Yoko' is
  // duidelijker dan 'Iemand' — geen verwarring over wie nou wat deed.
  if (!actorId) return 'Yoko'
  return teamData.members.find(m => m.id === actorId)?.name ?? actorId
}

function actionLabel(n: Notification): string {
  // Systeem-meldingen (actor_id = null) gebruiken neutrale taal —
  // 'reageerde op' suggereert een persoon, wat klopt voor user-comments
  // maar misleidt voor auto-overdue waarschuwingen.
  const isSystem = !n.actor_id
  switch (n.kind) {
    case 'mention':  return 'noemde je in'
    case 'assigned': return 'wees je toe aan'
    case 'comment':  return isSystem ? 'signaleert:' : 'reageerde op'
  }
}

export function NotificationBell({ label }: { label?: string } = {}) {
  const { profile }  = useProfile()
  const { getPhoto } = useTeamPhotos()
  const memberId     = profile?.memberId
  const [open, setOpen] = useState(false)
  const [items, setItems] = useState<Notification[]>([])
  const [reviews,setReviews]=useState<ExportReview[]>([])
  const [saving,setSaving]=useState(false)
  const [reviewError,setReviewError]=useState('')
  const [scanFailed,setScanFailed]=useState(false)
  const [reviewKey,setReviewKey]=useState('')
  const reviewIndex=Math.max(0,reviews.findIndex(r=>r.key===reviewKey))
  const currentReview=memberId==='menno'?reviews[reviewIndex]:undefined
  const generation=useRef(0)
  useEffect(()=>{
    if(!supabase || memberId!=='menno'){setReviews([]);return}
    const ac=new AbortController()
    async function refresh(){
      if(document.hidden)return
      const request=++generation.current
      try{
        const {pending}=await studio('review',{},ac.signal)
        if(!ac.signal.aborted && request===generation.current){
          setReviews(pending);setScanFailed(false)
        }
      }catch(e){
        if(!ac.signal.aborted && request===generation.current){
          setReviews([]);setScanFailed(!(e instanceof Error && e.message==='unlinked'))
        }
      }
    }
    const stop=scheduleStories(refresh)
    return ()=>{ac.abort();stop()}
  },[memberId])
  async function decide(show:boolean){
    if(!currentReview || saving)return
    setSaving(true);setReviewError('')
    try{
      const {pending}=await studio('decide',{key:currentReview.key,show})
      generation.current++
      setReviewKey(pending[reviewIndex]?.key ?? '')
      setReviews(pending)
      if(show)window.dispatchEvent(new Event('studio-export-approved'))
    }catch{setReviewError('Keuze niet bevestigd. Ververs en probeer opnieuw.')}
    finally{setSaving(false)}
  }
  const wrapRef = useRef<HTMLDivElement>(null)
  const btnRef  = useRef<HTMLButtonElement>(null)
  const [popPos, setPopPos] = useState<{ top: number; left: number } | null>(null)

  function computePos() {
    if (!btnRef.current) return null
    const r = btnRef.current.getBoundingClientRect()
    // Pop-out onder de bell, links uitgelijnd met de knop. Clamp tegen
    // de rechter scherm-rand zodat de popup nooit buiten beeld valt.
    const popW = 360
    const left = Math.min(r.left, window.innerWidth - popW - 8)
    return {
      top:  Math.min(r.bottom + 6, window.innerHeight - 24),
      left: Math.max(8, left),
    }
  }

  function toggleOpen() {
    if (!open) {
      const p = computePos()
      if (p) setPopPos(p)
    }
    setOpen(o => !o)
  }

  // herbereken positie tijdens scrollen/resizen zolang open
  useEffect(() => {
    if (!open) return
    const recompute = () => {
      const p = computePos()
      if (p) setPopPos(p)
    }
    window.addEventListener('resize', recompute)
    window.addEventListener('scroll', recompute, true)
    return () => {
      window.removeEventListener('resize', recompute)
      window.removeEventListener('scroll', recompute, true)
    }
  }, [open])

  useEffect(() => {
    if (!memberId) return
    async function refresh() {
      if (!memberId) return
      setItems(await loadNotifications(memberId))
    }
    refresh()
    const offEvent  = onNotificationsChange(refresh)
    const offRemote = subscribeRemoteNotifications(memberId)
    // Realtime houdt de badge direct bij. Alleen iedere 30 minuten een
    // herstelcheck voor een gemiste websocket-update; niet meer elke 30 sec.
    const timer = window.setInterval(() => { if (!document.hidden) refresh() }, 30 * 60_000)
    window.addEventListener('focus', refresh)
    return () => { offEvent(); offRemote(); window.clearInterval(timer); window.removeEventListener('focus', refresh) }
  }, [memberId])

  // sluit op klik buiten — popup leeft via portal, dus check zowel de
  // bell-wrapper als het popup-element
  useEffect(() => {
    if (!open) return
    const handler = (e: Event) => {
      const t = e.target as HTMLElement | null
      if (wrapRef.current?.contains(t)) return
      if (t?.closest?.('[data-bell-popover]')) return
      setOpen(false)
    }
    document.addEventListener('mousedown', handler)
    document.addEventListener('touchstart', handler)
    return () => {
      document.removeEventListener('mousedown', handler)
      document.removeEventListener('touchstart', handler)
    }
  }, [open])

  if (!memberId) return null
  const unread = items.filter(i => !i.read).length + (currentReview?reviews.length:0)

  return (
    <div ref={wrapRef} style={{ position: 'relative' }}>
      <button ref={btnRef} onClick={toggleOpen} aria-label="Meldingen"
        title={unread > 0 ? `${unread} ongelezen meldingen` : 'Geen nieuwe meldingen'}
        style={{
          background: unread > 0 ? 'var(--accent-light)' : 'var(--bg-card)',
          border: `1px solid ${unread > 0 ? 'var(--accent)' : 'var(--border-light)'}`,
          cursor: 'pointer',
          width: label ? '100%' : 36, height: 36, borderRadius: 9, position: 'relative',
          color: unread > 0 ? 'var(--accent)' : 'var(--text-secondary)',
          display: 'inline-flex', alignItems: 'center', justifyContent: label ? 'flex-start' : 'center', gap: 8,
          padding: label ? '0 12px' : 0, boxShadow: '0 1px 3px rgba(0,0,0,0.06)',
          transition: 'background 0.15s',
        }}
        onMouseEnter={e => (e.currentTarget.style.background = unread > 0 ? 'var(--accent-light)' : 'var(--bg-hover)')}
        onMouseLeave={e => (e.currentTarget.style.background = unread > 0 ? 'var(--accent-light)' : 'var(--bg-card)')}>
        <IconBell size={18} strokeWidth={1.8} />
        {label && <span style={{ fontSize: 13, fontWeight: 600 }}>{label}</span>}
        {unread > 0 && (
          <span style={{
            position: 'absolute', top: 2, right: 2,
            minWidth: 16, height: 16, padding: '0 4px', borderRadius: 8,
            background: '#e2445c', color: '#fff', fontSize: 10, fontWeight: 700,
            display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
            lineHeight: 1, border: '2px solid var(--bg-base)',
          }}>
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </button>
      {open && popPos && typeof document !== 'undefined' && createPortal(
        <div data-bell-popover style={{
          // Het mobiele fullscreen-menu staat op z=9500. De popover leeft
          // via een portal in document.body en moet daar dus expliciet boven
          // staan; anders opent hij wel maar blijft volledig achter het menu.
          position: 'fixed', top: popPos.top, left: popPos.left, zIndex: 10020,
          width: 'min(360px, calc(100vw - 16px))', maxHeight: '70vh', overflowY: 'auto',
          background: 'var(--bg-card)', border: '1px solid var(--border)',
          borderRadius: 12, padding: 4,
          boxShadow: '0 16px 40px rgba(0,0,0,0.30), 0 2px 6px rgba(0,0,0,0.10)',
        }}>
          <div style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            padding: '10px 12px 8px', gap: 8,
            borderBottom: '1px solid var(--border-light)',
          }}>
            <strong style={{ fontSize: 14, color: 'var(--text-primary)', fontWeight: 700 }}>Meldingen</strong>
            <div style={{ display: 'inline-flex', gap: 10, alignItems: 'center' }}>
              {items.some(i=>!i.read) && (
                <button onClick={() => memberId && markAllRead(memberId)}
                  style={{ background: 'none', border: 'none', cursor: 'pointer',
                    fontSize: 12, color: 'var(--text-secondary)', padding: 0, fontWeight: 500 }}>
                  Alles gelezen
                </button>
              )}
              {items.length > 0 && (
                <button onClick={() => {
                  if (!memberId) return
                  if (window.confirm(`Alle ${items.length} meldingen verwijderen?`)) deleteAll(memberId)
                }}
                  style={{ background: 'none', border: 'none', cursor: 'pointer',
                    fontSize: 12, color: 'var(--red, #e2445c)', padding: 0, fontWeight: 600 }}>
                  Leegmaken
                </button>
              )}
            </div>
          </div>
          {scanFailed && memberId==='menno' && <p role="status" style={{paddingInline:12,fontSize:13}}>Nieuwe exports konden niet worden gecontroleerd.</p>}
          {currentReview && <section style={{padding:12,borderBottom:'1px solid var(--border-light)',fontSize:14,overflowWrap:'anywhere'}}>
            <strong>In stories tonen?{reviews.length>1?' · '+(reviewIndex+1)+' van '+reviews.length:''}</strong>
            {reviews.length>1 && <button className="yoko-control-button" disabled={saving} style={{marginLeft:8,padding:'6px 10px'}}
              onClick={()=>{setReviewError('');setReviewKey(reviews[(reviewIndex+1)%reviews.length].key)}}>Volgende ›</button>}
            {currentReview.suggestion && <div style={{marginTop:8}}>Suggestie uit map: <strong>{currentReview.suggestion}</strong></div>}
            <p style={{margin:'6px 0',color:'var(--text-secondary)'}}>Geen agendaitem gevonden. Na akkoord ziet iedereen met een plannerlogin deze versie.</p>
            <a href={dropboxPath(currentReview.path)} target="_blank" rel="noreferrer" style={{color:'var(--text-primary)'}}>{currentReview.name} ↗</a>
            <small style={{display:'block',margin:'4px 0 10px',color:'var(--text-muted)'}}>
              {new Date(currentReview.modified).toLocaleDateString('nl-NL')} · {currentReview.path.slice(0,currentReview.path.lastIndexOf('/'))}
            </small>
            <button disabled={saving} className="yoko-primary-button" style={{padding:'9px 12px'}} onClick={()=>decide(true)}>Toon in stories</button>
            <button disabled={saving} className="yoko-control-button" style={{padding:'9px 12px',marginLeft:8}} onClick={()=>decide(false)}>Overslaan</button>
            {reviewError && <p role="alert">{reviewError}</p>}
          </section>}
          {items.length === 0 && !currentReview ? (
            <p style={{ padding: '14px 12px', fontSize: 13, color: 'var(--text-muted)', margin: 0 }}>
              Geen meldingen — even kalm.
            </p>
          ) : items.map(n => {
            const photo = n.actor_id ? getPhoto(n.actor_id) : null
            const Inner = (
              <div style={{ display: 'flex', gap: 9, padding: '8px 10px',
                background: n.read ? 'transparent' : 'var(--accent-light)',
                borderRadius: 7, alignItems: 'flex-start' }}>
                {photo ? (
                  <img src={photo} alt="" style={{ width: 28, height: 28, borderRadius: '50%', objectFit: 'cover', flexShrink: 0 }} />
                ) : (
                  <span style={{ width: 28, height: 28, borderRadius: '50%', background: 'var(--bg-hover)',
                    display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                    fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', flexShrink: 0 }}>
                    {actorName(n.actor_id).split(' ').map(w => w[0]).slice(0, 2).join('').toUpperCase()}
                  </span>
                )}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13, color: 'var(--text-primary)', lineHeight: 1.45 }}>
                    <strong style={{ fontWeight: 700 }}>{actorName(n.actor_id)}</strong>{' '}
                    <span style={{ color: 'var(--text-primary)' }}>{actionLabel(n)}</span>{' '}
                    {n.body && <em style={{ color: 'var(--text-secondary)', fontStyle: 'normal', fontWeight: 500 }}>&quot;{n.body}&quot;</em>}
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 3, fontWeight: 500 }}>
                    {fmtRelative(n.created_at)}
                  </div>
                </div>
                {!n.read && (
                  <span aria-hidden style={{ width: 7, height: 7, borderRadius: '50%', background: 'var(--accent)', marginTop: 6, flexShrink: 0 }} />
                )}
              </div>
            )
            return n.href ? (
              <Link key={n.id} href={n.href}
                onClick={() => {
                  setOpen(false); markRead(n.id)
                  const url = new URL(n.href!, window.location.origin)
                  const id = url.searchParams.get('drawer')
                  if (id) window.dispatchEvent(new CustomEvent('yoko-open-item', { detail: {
                    board: decodeURIComponent(url.pathname.split('/')[2] ?? ''), id,
                    subitemId: url.searchParams.get('subitem') ?? undefined,
                  } }))
                }}
                style={{ display: 'block', textDecoration: 'none' }}>
                {Inner}
              </Link>
            ) : (
              <button key={n.id}
                onClick={() => markRead(n.id)}
                style={{ width: '100%', background: 'none', border: 'none', padding: 0, cursor: 'pointer', textAlign: 'left' }}>
                {Inner}
              </button>
            )
          })}
        </div>,
        document.body
      )}
    </div>
  )
}

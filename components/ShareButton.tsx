'use client'

import { useState, useEffect, useRef, useMemo } from 'react'
import type { BoardGroup } from '@/lib/boards'
import { supabase } from '@/lib/supabase'
import { sharePath } from '@/lib/shareBoard'
import { PortalDropdown } from './DateRangeCell'

export function ShareButton({ boardId, groups }: { boardId: string; groups: BoardGroup[] }) {
  const [open, setOpen]     = useState(false)
  const [copied, setCopied] = useState(false)
  const [selectedGroupIds, setSelectedGroupIds] = useState<Set<string>>(() => new Set(groups.map(group => group.id)))
  const previousAvailableGroupIds = useRef<Set<string>>(new Set())
  const btnRef = useRef<HTMLButtonElement>(null)
  const shareableGroups = useMemo(() => groups.filter(group => group.items.length > 0), [groups])
  const allSelected = shareableGroups.length > 0 && shareableGroups.every(group => selectedGroupIds.has(group.id))
  const selectedCount = shareableGroups.filter(group => selectedGroupIds.has(group.id)).length
  const baseUrl = (() => {
    const base = (typeof window !== 'undefined' ? window.location.origin : '') + sharePath(boardId)
    if (allSelected) return base
    const ids = shareableGroups.filter(group => selectedGroupIds.has(group.id)).map(group => group.id)
    return ids.length > 0 ? `${base}?groups=${encodeURIComponent(ids.join(','))}` : base
  })()

  const [signedLink, setSignedLink] = useState<{ base: string; url: string } | null>(null)
  const [shareError, setShareError] = useState('')
  const legacyShare = ['nederland', 'vlaanderen', 'pnp'].includes(boardId)
  const url = !selectedCount ? '' : legacyShare ? baseUrl : signedLink?.base === baseUrl ? signedLink.url : ''
  useEffect(() => {
    if (!open || legacyShare || !selectedCount) return
    let cancelled = false
    setShareError('')
    async function prepare() {
      try {
        const session = await supabase?.auth.getSession()
        const token = session?.data.session?.access_token
        if (!token) throw new Error('Log opnieuw in om te delen.')
        const scope = new URL(baseUrl, window.location.origin).searchParams.get('groups') ?? ''
        const response = await fetch(`/api/share/${boardId}`, {
          method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ groups: scope }),
        })
        const result = await response.json()
        if (!response.ok || !result.token) throw new Error(result.error ?? 'Deellink maken mislukt')
        if (!cancelled) setSignedLink({ base: baseUrl, url: baseUrl + (baseUrl.includes('?') ? '&' : '?') + 'token=' + result.token })
      } catch (error) { if (!cancelled) setShareError(error instanceof Error ? error.message : 'Deellink maken mislukt') }
    }
    void prepare()
    return () => { cancelled = true }
  }, [open, legacyShare, baseUrl, boardId, selectedCount])

  useEffect(() => {
    const previousAvailable = previousAvailableGroupIds.current
    const available = new Set(shareableGroups.map(group => group.id))
    setSelectedGroupIds(previous => {
      const next = new Set([...previous].filter(id => available.has(id)))
      // Nieuwe groepen standaard meenemen zolang de gebruiker nog de
      // volledige selectie deelt; zo verdwijnen ze niet stil uit de link.
      const hadAllPrevious = previousAvailable.size === 0 || [...previousAvailable].every(id => previous.has(id))
      if (hadAllPrevious) available.forEach(id => next.add(id))
      return next
    })
    previousAvailableGroupIds.current = available
  }, [shareableGroups])

  function toggleGroup(id: string) {
    setSelectedGroupIds(previous => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
    setCopied(false)
  }

  async function copy() {
    if (!url) return
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      setTimeout(() => setCopied(false), 1800)
    } catch {}
  }

  return (
    <>
      <button ref={btnRef} onClick={() => setOpen(o => !o)} className={open ? 'yoko-primary-button' : 'yoko-control-button'}
        title="Deel: genereer een publieke read-only link"
        aria-label="Deel"
        style={{ padding: '7px 9px', borderRadius: 6, fontSize: 12, fontWeight: 600,
          background: open ? 'var(--accent-light)' : 'var(--bg-card)',
          border: `1px solid ${open ? 'var(--accent)' : 'var(--border)'}`,
          color: open ? 'var(--accent)' : 'var(--text-secondary)',
          cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
        {/* Standaard share-icoon: box met pijl-omhoog uit de bovenkant. */}
        <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7" />
          <polyline points="16 6 12 2 8 6" />
          <line x1="12" y1="2" x2="12" y2="15" />
        </svg>
      </button>
      {open && (
        <PortalDropdown anchor={btnRef} onClose={() => setOpen(false)}>
          <div style={{
            background: 'var(--bg-card)', border: '1px solid var(--border)',
            borderRadius: 10, padding: 14, width: 340, maxWidth: 'calc(100vw - 16px)',
            boxShadow: '0 12px 32px rgba(0,0,0,0.32)',
          }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)', marginBottom: 4 }}>
              Deelbare read-only link
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginBottom: 10, lineHeight: 1.4 }}>
              Iedereen met deze URL kan de gekozen groepen zonder login bekijken.
              Interne notities, contactgegevens en deadlines worden niet getoond.
            </div>
            <div style={{ marginBottom: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 7 }}>
                <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--text-secondary)' }}>
                  Groepen · {selectedCount} geselecteerd
                </span>
                <button type="button"
                  onClick={() => {
                    setSelectedGroupIds(allSelected ? new Set() : new Set(shareableGroups.map(group => group.id)))
                    setCopied(false)
                  }}
                  style={{ border: 'none', background: 'none', color: 'var(--accent)', cursor: 'pointer', fontSize: 11, fontWeight: 700, padding: 0 }}>
                  {allSelected ? 'Deselecteer alles' : 'Selecteer alles'}
                </button>
              </div>
              <div style={{ maxHeight: 180, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4, padding: 6,
                border: '1px solid var(--border-light)', borderRadius: 8, background: 'var(--bg-base)' }}>
                {shareableGroups.map(group => {
                  const checked = selectedGroupIds.has(group.id)
                  return (
                    <label key={group.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 7px', borderRadius: 6,
                      background: checked ? group.color + '18' : 'transparent', cursor: 'pointer', fontSize: 12,
                      color: checked ? 'var(--text-primary)' : 'var(--text-secondary)' }}>
                      <input type="checkbox" checked={checked} onChange={() => toggleGroup(group.id)}
                        style={{ accentColor: group.color, cursor: 'pointer' }} />
                      <span style={{ width: 8, height: 8, borderRadius: 2, background: group.color, flexShrink: 0 }} />
                      <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: checked ? 650 : 500 }}>
                        {group.name}
                      </span>
                      <span style={{ color: 'var(--text-muted)', fontSize: 10.5 }}>{group.items.length}</span>
                    </label>
                  )
                })}
              </div>
              {selectedCount === 0 && (
                <div style={{ color: 'var(--red)', fontSize: 11, marginTop: 6 }}>Kies minimaal één groep.</div>
              )}
            </div>
            <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
              <input readOnly value={url}
                onFocus={e => e.currentTarget.select()}
                style={{ flex: 1, padding: '6px 10px', borderRadius: 6,
                  border: '1px solid var(--border-light)', background: 'var(--bg-base)',
                  color: 'var(--text-primary)', fontSize: 11.5, outline: 'none', fontFamily: 'inherit' }} />
              <button onClick={copy} disabled={selectedCount === 0 || !url}
                style={{ padding: '6px 14px', borderRadius: 6, border: 'none',
                  background: copied ? 'var(--accent)' : 'var(--bg-hover)',
                  color: copied ? '#fff' : 'var(--text-primary)',
                  fontSize: 11.5, fontWeight: 700, cursor: selectedCount === 0 ? 'not-allowed' : 'pointer', flexShrink: 0,
                  opacity: selectedCount === 0 ? 0.45 : 1,
                  transition: 'background 0.15s' }}>
                {copied ? '✓ Gekopieerd' : 'Kopieer'}
              </button>
            </div>
            {shareError && <p role="alert">{shareError}</p>}
            {selectedCount > 0 && !url && !shareError && <p>Deellink wordt gemaakt…</p>}
            <a href={selectedCount > 0 && url ? url : undefined} target="_blank" rel="noopener noreferrer"
              style={{ fontSize: 11, color: 'var(--text-muted)', textDecoration: 'underline', cursor: 'pointer' }}>
              Open in nieuwe tab →
            </a>
          </div>
        </PortalDropdown>
      )}
    </>
  )
}

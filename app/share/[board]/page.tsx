'use client'

import { useEffect, useState, useMemo, useRef } from 'react'
import Image from 'next/image'
import { useParams } from 'next/navigation'
import { BOARD_COLORS } from '@/lib/workload'
import { staticAvatarUrl } from '@/lib/avatarAssets'
import { UREN_PER_DAG } from '@/lib/sjabloonPlan'
import { DatumVeld } from '@/components/DatumVeld'

const nlNumber = new Intl.NumberFormat('nl-NL', { maximumFractionDigits: 1 })
const workColumns = '112px minmax(200px,1fr) minmax(160px,.8fr) minmax(122px,auto)'

function ShareHours({ hours }: { hours: number }) {
  const days = Math.round(hours / UREN_PER_DAG * 10) / 10
  const label = hours > 0 && days === 0 ? '< 0,1 dag' : `${nlNumber.format(days)} ${days > 0 && days <= 1 ? 'dag' : 'dagen'}`
  return <span style={{ display: 'inline-flex', alignItems: 'baseline', justifyContent: 'inherit', flexWrap: 'wrap', gap: '3px 6px', maxWidth: '100%', fontVariantNumeric: 'tabular-nums' }}>
    <span>{nlNumber.format(hours)}u</span>
    <small title={`1 werkdag = ${UREN_PER_DAG} uur`} style={{ fontSize: 12, fontWeight: 500, letterSpacing: 'normal', whiteSpace: 'nowrap', opacity: .8 }}>{label}</small>
  </span>
}

// Read-only data shape die de /api/share/[board] endpoint teruggeeft.
// Bewust een subset van BoardItem — gevoelige velden (notes, journal,
// contactpersoon, links, est_hours, deadline) komen er niet door.
type ShareSubItem = {
  id:        string
  name:      string
  startDate: string | null
  endDate:   string | null
  status:    string
  estHours:  number
  ownerIds:  string[]
}
type ShareItem = {
  id:        string
  name:      string
  ownerIds:  string[]
  status:    string
  startDate: string | null
  endDate:   string | null
  estHours:  number
  subitems:  ShareSubItem[]
}
type ShareGroup = {
  id:    string
  name:  string
  color: string
  items: ShareItem[]
}
type MonthlyHours = { key: string; label: string; hours: number; isCurrent: boolean }
type ShareComment = { id: string; author: string; body: string; createdAt: string }
type ShareOwner = { id: string; name: string; color: string; photo: string | null }

const NL_MON = ['jan','feb','mrt','apr','mei','jun','jul','aug','sep','okt','nov','dec']
function fmtDate(iso: string | null): string {
  if (!iso) return '—'
  const d = new Date(iso)
  return `${d.getDate()} ${NL_MON[d.getMonth()]}`
}

type Preset = 'all' | 'prevMonth' | 'month' | 'next' | 'quarter' | 'custom' | 'selectedMonth'

function monthStart(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`
}
function monthEnd(d: Date): string {
  const e = new Date(d.getFullYear(), d.getMonth() + 1, 0)
  return `${e.getFullYear()}-${String(e.getMonth() + 1).padStart(2, '0')}-${String(e.getDate()).padStart(2, '0')}`
}
function addMonths(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth() + n, 1)
}

function hoursInSelectedRange(start: string | null, end: string | null, hours: number, from: string, until: string): number {
  if (!start || hours <= 0) return 0
  const s = new Date(`${start}T00:00:00`)
  const e = new Date(`${end ?? start}T00:00:00`)
  if (e < s) return 0
  const rangeStart = from ? new Date(`${from}T00:00:00`) : s
  const rangeEnd = until ? new Date(`${until}T23:59:59`) : e
  const overlapStart = s > rangeStart ? s : rangeStart
  const overlapEnd = e < rangeEnd ? e : rangeEnd
  if (overlapEnd < overlapStart) return 0
  const totalDays = Math.round((e.getTime() - s.getTime()) / 86400000) + 1
  const overlapDays = Math.round((overlapEnd.getTime() - overlapStart.getTime()) / 86400000) + 1
  return hours * (overlapDays / Math.max(1, totalDays))
}

function ShareOwnerAvatar({ owner }: { owner: ShareOwner }) {
  const [photoFailed, setPhotoFailed] = useState(false)
  const photo = photoFailed ? null : (owner.photo ?? staticAvatarUrl(owner.id))
  const initials = owner.name.split(/\s+/).filter(Boolean).map(word => word[0]).slice(0, 2).join('').toUpperCase()
  const sharedStyle = {
    width: 29, height: 29, borderRadius: '50%', flexShrink: 0,
    border: '2px solid var(--bg-card)', boxShadow: `0 0 0 1px ${owner.color}66`,
  } as const
  if (photo) {
    return <img src={photo} alt={owner.name} title={owner.name} onError={() => setPhotoFailed(true)}
      style={{ ...sharedStyle, objectFit: 'cover' }} />
  }
  return (
    <span title={owner.name} aria-label={owner.name} style={{
      ...sharedStyle, display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
      background: owner.color + '2b', color: owner.color, fontSize: 9.5, fontWeight: 800,
    }}>{initials || '?'}</span>
  )
}

function ShareOwners({ ownerIds, ownersById }: { ownerIds: string[]; ownersById: Map<string, ShareOwner> }) {
  const owners = [...new Set(ownerIds)]
    .filter(id => id && id !== 'unassigned')
    .map(id => ownersById.get(id) ?? {
      id, name: id.replace(/[-_]+/g, ' ').replace(/\b\w/g, letter => letter.toUpperCase()),
      color: '#9aadbd', photo: null,
    })
  if (owners.length === 0) return <span style={{ color: 'var(--text-muted)' }}>—</span>
  return (
    <span style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
      <span aria-label={owners.map(owner => owner.name).join(', ')} style={{ display: 'flex', paddingLeft: 1, flexShrink: 0 }}>
        {owners.map((owner, index) => (
          <span key={owner.id} style={{ display: 'inline-flex', marginLeft: index === 0 ? 0 : -7, position: 'relative', zIndex: owners.length - index }}>
            <ShareOwnerAvatar owner={owner} />
          </span>
        ))}
      </span>
      <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12, color: 'var(--text-secondary)' }}>
        {owners.map(owner => owner.name).join(', ')}
      </span>
    </span>
  )
}

export default function ShareBoardPage() {
  const params = useParams<{ board: string }>()
  const board = params.board

  const [groups, setGroups]             = useState<ShareGroup[]>([])
  const [owners, setOwners]             = useState<ShareOwner[]>([])
  const [, setMonthlyHours] = useState<MonthlyHours[]>([])
  const [loading, setLoading]           = useState(true)
  const [error, setError]               = useState<string | null>(null)
  const [comments, setComments]         = useState<ShareComment[]>([])
  const [commentAuthor, setCommentAuthor] = useState('')
  const [commentBody, setCommentBody]   = useState('')
  const [commentSaving, setCommentSaving] = useState(false)
  const [commentError, setCommentError] = useState<string | null>(null)

  const [preset, setPreset]     = useState<Preset>('month')
  const [monthCursor, setMonthCursor] = useState(0)
  const monthWheelAt = useRef(0)
  const [from, setFrom]         = useState('')
  const [until, setUntil]       = useState('')
  const [selectedGroupIds, setSelectedGroupIds] = useState<Set<string>>(new Set())

  useEffect(() => {
    if (!board) { setLoading(false); return }
    setLoading(true); setError(null)
    const search = new URLSearchParams(window.location.search)
    const apiUrl = `/api/share/${board}?${search.toString()}`
    fetch(apiUrl, { cache: 'no-store' })
      .then(async r => {
        const j = await r.json().catch(() => ({}))
        if (!r.ok || !j?.ok) { setError(j?.error ?? 'Kon bord niet laden'); setGroups([]); return }
        const loadedGroups = (j.groups ?? []) as ShareGroup[]
        setGroups(loadedGroups)
        setOwners((j.owners ?? []) as ShareOwner[])
        setComments((j.comments ?? []) as ShareComment[])
        setSelectedGroupIds(new Set(loadedGroups.map(group => group.id)))
        setMonthlyHours((j.monthlyHours ?? []) as MonthlyHours[])
      })
      .catch(() => setError('Netwerkfout'))
      .finally(() => setLoading(false))
  }, [board])

  // Preset → from/until afleiden, behalve voor 'custom' (dan zelf invullen).
  useEffect(() => {
    const today = new Date()
    if (preset === 'all')    { setFrom(''); setUntil(''); return }
    if (preset === 'prevMonth') {
      const p = addMonths(today, -1)
      setFrom(monthStart(p)); setUntil(monthEnd(p)); return
    }
    if (preset === 'month')  { setFrom(monthStart(today));         setUntil(monthEnd(today));               return }
    if (preset === 'next')   {
      const n = addMonths(today, 1)
      setFrom(monthStart(n)); setUntil(monthEnd(n)); return
    }
    if (preset === 'quarter') {
      setFrom(monthStart(today))
      setUntil(monthEnd(addMonths(today, 2)))
      return
    }
    // custom: laat from/until staan zoals user typt
  }, [preset])

  // Items filteren op overlap met from/until.
  const selectedGroups = useMemo(
    () => groups.filter(group => selectedGroupIds.has(group.id)),
    [groups, selectedGroupIds],
  )
  const ownersById = useMemo(() => new Map(owners.map(owner => [owner.id, owner])), [owners])

  const allGroupsSelected = groups.length > 0 && groups.every(group => selectedGroupIds.has(group.id))
  const selectedGroupLabel = selectedGroups.length === 0
    ? 'Geen groepen'
    : selectedGroups.length === groups.length
      ? 'Alle gedeelde groepen'
      : selectedGroups.map(group => group.name).join(', ')

  function toggleGroup(id: string) {
    setSelectedGroupIds(previous => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const workRows = useMemo(() => selectedGroups.flatMap(group => group.items.flatMap(item => {
    const datedSubs = item.subitems.filter(sub => sub.startDate || sub.endDate)
    const sources = datedSubs.length > 0
      ? datedSubs.map(sub => ({
          id: sub.id,
          name: sub.name || item.name,
          startDate: sub.startDate ?? sub.endDate,
          endDate: sub.endDate ?? sub.startDate,
          status: sub.status || item.status,
          ownerIds: sub.ownerIds?.length ? sub.ownerIds : item.ownerIds,
          estHours: sub.estHours,
        }))
      : [{ id: item.id, name: item.name, startDate: item.startDate, endDate: item.endDate, status: item.status, ownerIds: item.ownerIds, estHours: item.estHours }]
    return sources.map(source => ({
      ...source,
      groupId: group.id,
      groupName: group.name,
      color: group.color,
      hours: Math.round(hoursInSelectedRange(source.startDate, source.endDate, source.estHours, from, until) * 10) / 10,
    })).filter(row => row.hours > 0)
  })).sort((a, b) => String(b.startDate ?? '').localeCompare(String(a.startDate ?? '')) || a.name.localeCompare(b.name)), [selectedGroups, from, until])

  const periodHours = Math.round(workRows.reduce((sum, item) => sum + item.hours, 0) * 10) / 10

  const visibleMonthlyHours = useMemo(() => [-1, 0, 1].map(delta => {
    const date = addMonths(new Date(), monthCursor + delta)
    const year = date.getFullYear()
    const monthNumber = date.getMonth() + 1
    const key = `${year}-${String(monthNumber).padStart(2, '0')}`
    const monthFrom = `${key}-01`
    const monthUntil = monthEnd(new Date(year, monthNumber - 1, 1))
    const hours = selectedGroups.flatMap(group => group.items).reduce((total, item) => {
      const datedSubs = item.subitems.filter(sub => sub.startDate || sub.endDate)
      if (datedSubs.length > 0) {
        return total + datedSubs.reduce((sum, sub) => sum + hoursInSelectedRange(sub.startDate ?? sub.endDate, sub.endDate ?? sub.startDate, sub.estHours, monthFrom, monthUntil), 0)
      }
      return total + hoursInSelectedRange(item.startDate, item.endDate, item.estHours, monthFrom, monthUntil)
    }, 0)
    const now = new Date()
    return {
      key,
      label: date.toLocaleDateString('nl-NL', { month: 'long', year: 'numeric' }),
      isCurrent: year === now.getFullYear() && monthNumber === now.getMonth() + 1,
      hours: Math.round(hours * 10) / 10,
    }
  }), [monthCursor, selectedGroups])

  const stats = useMemo(() => {
    const total = workRows.length
    const done  = workRows.filter(i => i.status === 'Done').length
    return { total, done, pct: total > 0 ? Math.round((done / total) * 100) : 0 }
  }, [workRows])

  async function submitComment() {
    const text = commentBody.trim()
    if (!text || commentSaving) return
    setCommentSaving(true); setCommentError(null)
    try {
      const search = new URLSearchParams(window.location.search)
      const response = await fetch(`/api/share/${board}?${search.toString()}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ author: commentAuthor, body: text }),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok || !result?.comment) throw new Error(result?.error ?? 'Reactie opslaan mislukt.')
      setComments(current => [...current, result.comment as ShareComment])
      setCommentBody('')
    } catch (err) {
      setCommentError(err instanceof Error ? err.message : 'Reactie opslaan mislukt.')
    } finally {
      setCommentSaving(false)
    }
  }

  if (loading) {
    return <main style={{ padding: '60px 20px', textAlign: 'center', color: 'var(--text-muted)' }}>Laden…</main>
  }
  if (error) {
    return (
      <main style={{ padding: '60px 20px', textAlign: 'center' }}>
        <h1 style={{ fontSize: 22, color: 'var(--text-primary)' }}>Bord niet beschikbaar</h1>
        <p style={{ color: 'var(--text-muted)' }}>{error}</p>
      </main>
    )
  }

  const color = BOARD_COLORS[board] ?? 'var(--accent)'

  return (
    <main style={{ width: '100%', minWidth: 0, boxSizing: 'border-box', maxWidth: 960, margin: '0 auto', padding: '40px 24px 80px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 18 }}>
        <Image src="/yoko-logo.png" alt="Studio Yoko" width={34} height={34} priority unoptimized
          style={{ display: 'block', width: 34, height: 34 }} />
        <div>
          <div style={{ fontSize: 13, color: 'var(--text-primary)', fontWeight: 750, lineHeight: 1.15 }}>Studio Yoko</div>
          <div style={{ marginTop: 3, fontSize: 10.5, color: 'var(--text-muted)', fontWeight: 650, letterSpacing: '0.04em', textTransform: 'uppercase' }}>
            Gedeelde planning · alleen lezen
          </div>
        </div>
      </div>
      <h1 style={{ fontSize: 36, fontWeight: 700, margin: '0 0 4px', color: 'var(--text-primary)', letterSpacing: '-0.02em', textTransform: 'capitalize' }}>
        {board}
      </h1>
      <p style={{ color: 'var(--text-muted)', fontSize: 13, margin: 0, marginBottom: 20 }}>
        {stats.total} items · {stats.done} afgerond · {stats.pct}% klaar
      </p>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
        <span aria-live="polite" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
          Periode: {from && until === monthEnd(new Date(`${from}T12:00:00`)) && from.endsWith('-01')
            ? new Date(`${from}T12:00:00`).toLocaleDateString('nl-NL', { month: 'long', year: 'numeric' })
            : from || until ? `${from ? fmtDate(from) : 'begin'} – ${until ? fmtDate(until) : 'nu'}` : 'alle datums'}
        </span>
        <button type="button" onClick={() => {
          const today = new Date()
          setMonthCursor(0); setPreset('month'); setFrom(monthStart(today)); setUntil(monthEnd(today))
        }} style={{ padding: '7px 12px', borderRadius: 8, border: '1px solid var(--border-light)', background: 'var(--bg-card)', color: 'var(--text-primary)', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
          Terug naar deze maand
        </button>
      </div>
      {/* De pijlen bladeren; een kaart selecteert de periode voor de lijst. */}
      {visibleMonthlyHours.length === 3 && (
        <div onWheel={event => {
          const direction = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY
          if (Math.abs(direction) < 8 || Date.now() - monthWheelAt.current < 250) return
          monthWheelAt.current = Date.now()
          setMonthCursor(current => current + (direction > 0 ? 1 : -1))
        }} style={{ display: 'grid', gridTemplateColumns: '34px minmax(0, 1fr) 34px', gap: 8, alignItems: 'stretch', marginBottom: 24 }}>
          <button onClick={() => setMonthCursor(current => current - 1)} aria-label="Een maand terug"
            style={{ border: 'none', borderRadius: 10, background: 'var(--bg-card)', color: 'var(--text-secondary)', cursor: 'pointer', fontSize: 18 }}>‹</button>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 10 }}>
          {visibleMonthlyHours.map(m => {
            const monthFrom = `${m.key}-01`
            const [year, month] = m.key.split('-').map(Number)
            const monthUntil = monthEnd(new Date(year, month - 1, 1))
            const active = from === monthFrom && until === monthUntil
            return (
              <button key={m.key} aria-pressed={active} onClick={() => { setPreset('selectedMonth'); setFrom(monthFrom); setUntil(monthUntil) }}
                style={{
                  textAlign: 'left', cursor: 'pointer',
                  padding: 'clamp(10px, 2vw, 18px) clamp(7px, 2vw, 20px)', borderRadius: 12, minWidth: 0,
                  background: active ? 'var(--yellow)' : 'var(--bg-card)',
                  border: `1px solid ${active ? 'var(--yellow)' : 'var(--border-light)'}`,
                }}>
                <div style={{
                  fontSize: 'clamp(10px, 1.6vw, 12px)', fontWeight: 700, letterSpacing: '0.025em', textTransform: 'uppercase', overflowWrap: 'anywhere',
                  color: active ? '#1A1714' : m.isCurrent ? color : 'var(--text-secondary)', marginBottom: 8,
                  minHeight: '2.5em',
                }}>
                  {m.label}
                </div>
                <div style={{ fontSize: 'clamp(22px, 3vw, 30px)', lineHeight: 1.08, fontWeight: 700, color: active ? '#1A1714' : 'var(--text-primary)', letterSpacing: '-0.025em' }}>
                  {m.hours > 0 ? <ShareHours hours={m.hours} /> : '—'}
                </div>
                <div style={{ minHeight: '1.4em', fontSize: 10, fontWeight: 600, color: active ? '#1A1714' : color, marginTop: 7 }}>
                  {m.isCurrent ? 'Deze maand' : '\u00a0'}
                </div>
              </button>
            )
          })}
          </div>
          <button onClick={() => setMonthCursor(current => current + 1)} aria-label="Een maand verder"
            style={{ border: 'none', borderRadius: 10, background: 'var(--bg-card)', color: 'var(--text-secondary)', cursor: 'pointer', fontSize: 18 }}>›</button>
        </div>
      )}

      {/* Datum-filter — preset-knoppen + optionele custom range. */}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 24 }}>
        <details style={{ position: 'relative', marginRight: 6 }}>
          <summary style={{ listStyle: 'none', display: 'inline-flex', alignItems: 'center', gap: 7, minWidth: 190,
            padding: '6px 10px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--bg-card)',
            color: 'var(--text-primary)', fontSize: 12, fontWeight: 650, cursor: 'pointer' }}>
            <span aria-hidden style={{ fontSize: 12 }}>▽</span>
            <span style={{ flex: 1 }}>
              {selectedGroups.length === 0 ? 'Kies groepen' : selectedGroups.length === groups.length ? 'Alle groepen' : `${selectedGroups.length} groepen`}
            </span>
            <span style={{ color: 'var(--text-muted)', fontSize: 10 }}>▼</span>
          </summary>
          <div style={{ position: 'absolute', top: 'calc(100% + 5px)', left: 0, zIndex: 40, width: 260, maxHeight: 280, overflowY: 'auto',
            padding: 8, borderRadius: 10, border: '1px solid var(--border)', background: 'var(--bg-card)', boxShadow: '0 12px 30px rgba(0,0,0,0.28)' }}>
            <button type="button"
              onClick={() => setSelectedGroupIds(allGroupsSelected ? new Set() : new Set(groups.map(group => group.id)))}
              style={{ width: '100%', textAlign: 'left', padding: '6px 8px', marginBottom: 4, border: 'none', borderRadius: 6,
                background: 'var(--bg-hover)', color: 'var(--text-secondary)', fontSize: 11, fontWeight: 700, cursor: 'pointer' }}>
              {allGroupsSelected ? 'Deselecteer alles' : 'Selecteer alles'}
            </button>
            {groups.map(group => {
              const checked = selectedGroupIds.has(group.id)
              return (
                <label key={group.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 8px', borderRadius: 7,
                  background: checked ? 'var(--bg-hover)' : 'transparent', cursor: 'pointer', color: 'var(--text-primary)', fontSize: 12 }}>
                  <input type="checkbox" checked={checked} onChange={() => toggleGroup(group.id)} style={{ accentColor: group.color }} />
                  <span style={{ width: 8, height: 8, borderRadius: 2, background: group.color, flexShrink: 0 }} />
                  <span style={{ flex: 1, fontWeight: checked ? 650 : 500 }}>{group.name}</span>
                  <span style={{ color: 'var(--text-muted)', fontSize: 10.5 }}>{group.items.length}</span>
                </label>
              )
            })}
          </div>
        </details>
        <span aria-hidden style={{ width: 1, height: 24, background: 'var(--border-light)', marginRight: 2 }} />
        {([
          { id: 'all',       label: 'Alles' },
          { id: 'quarter',   label: '3 maanden' },
          { id: 'custom',    label: 'Eigen range' },
        ] as { id: Preset; label: string }[]).map(p => {
          const active = preset === p.id
          return (
            <button key={p.id} onClick={() => setPreset(p.id)}
              style={{
                padding: '6px 14px', borderRadius: 999, fontSize: 12, fontWeight: 600,
                background: active ? color : 'var(--bg-card)',
                color: active ? '#fff' : 'var(--text-secondary)',
                border: `1px solid ${active ? color : 'var(--border-light)'}`,
                cursor: 'pointer', transition: 'all 0.12s',
              }}>{p.label}</button>
          )
        })}
        {preset === 'custom' && (
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <DatumVeld value={from} ariaLabel="Van" onChange={v => setFrom(v ?? '')}
              style={{ padding: '5px 10px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--text-primary)', fontSize: 12 }} />
            <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>tot</span>
            <DatumVeld value={until} ariaLabel="Tot" onChange={v => setUntil(v ?? '')}
              style={{ padding: '5px 10px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--text-primary)', fontSize: 12 }} />
          </div>
        )}
      </div>

      <section aria-label="Urenverantwoording" style={{ marginBottom: 28 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 16, marginBottom: 10 }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 16, fontWeight: 700, color: 'var(--text-primary)' }}>Werkverantwoording</h2>
            <div style={{ marginTop: 3, fontSize: 11.5, color: 'var(--text-muted)' }}>
              {selectedGroupLabel}{from || until ? ` · ${from ? fmtDate(from) : 'begin'} – ${until ? fmtDate(until) : 'nu'}` : ' · alle datums'}
            </div>
          </div>
          <strong style={{ fontSize: 20, color: 'var(--text-primary)', textAlign: 'right', justifyContent: 'flex-end' }}><ShareHours hours={periodHours} /></strong>
        </div>
        <div style={{ overflowX: 'auto', background: 'var(--bg-card)', border: '1px solid var(--border-light)', borderRadius: 14, boxShadow: '0 8px 24px rgba(0,0,0,0.04)' }}>
          <div role="table" style={{ minWidth: 740 }}>
            <div role="row" style={{ display: 'grid', gridTemplateColumns: workColumns, gap: 18, padding: '10px 16px', background: 'var(--overlay-faint)', fontSize: 10.5, fontWeight: 750, color: 'var(--text-muted)', letterSpacing: '.06em', textTransform: 'uppercase' }}>
              <span role="columnheader">Datum</span><span role="columnheader">Werk</span><span role="columnheader">Door</span><span role="columnheader" style={{ textAlign: 'right' }}>Uren</span>
            </div>
            {workRows.length === 0 ? (
              <div style={{ padding: '22px 12px', color: 'var(--text-muted)', fontSize: 12 }}>Geen geschreven uren binnen deze selectie.</div>
            ) : workRows.map((row, index) => (
                <div role="row" key={`${row.groupId}-${row.id}-${row.startDate}-${index}`} style={{ display: 'grid', gridTemplateColumns: workColumns, gap: 18, alignItems: 'center', minHeight: 62, padding: '10px 16px', borderTop: '1px solid var(--border-light)', color: 'var(--text-primary)' }}>
                  <span role="cell" style={{ width: 'fit-content', padding: '4px 8px', borderRadius: 999, background: 'var(--overlay-faint)', fontSize: 11.5, color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                    {fmtDate(row.startDate)}{row.endDate && row.endDate !== row.startDate ? ` – ${fmtDate(row.endDate)}` : ''}
                  </span>
                  <span role="cell" style={{ minWidth: 0 }}>
                    <span style={{ display: 'block', fontSize: 13.5, fontWeight: 650, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{row.name}</span>
                    <span style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 3, fontSize: 10.5, color: 'var(--text-muted)' }}><i style={{ width: 7, height: 7, borderRadius: 2, background: row.color }} />{row.groupName}</span>
                  </span>
                  <span role="cell" style={{ minWidth: 0 }}><ShareOwners ownerIds={row.ownerIds} ownersById={ownersById} /></span>
                  <strong role="cell" style={{ textAlign: 'right', justifyContent: 'flex-end', fontSize: 15 }}><ShareHours hours={row.hours} /></strong>
                </div>
              ))}
          </div>
        </div>
      </section>

      <section aria-label="Vragen en opmerkingen" style={{ marginTop: 32 }}>
        <h2 style={{ margin: '0 0 4px', fontSize: 16, fontWeight: 700, color: 'var(--text-primary)' }}>Vragen over de uren</h2>
        <p style={{ margin: '0 0 16px', fontSize: 12, color: 'var(--text-muted)' }}>
          Klopt iets volgens jou niet? Laat hier precies weten om welk werk of welke datum het gaat.
        </p>
        {comments.length > 0 && (
          <div style={{ borderTop: '1px solid var(--border-light)', marginBottom: 18 }}>
            {comments.map(comment => (
              <article key={comment.id} style={{ padding: '12px 2px', borderBottom: '1px solid var(--border-light)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, marginBottom: 5 }}>
                  <strong style={{ fontSize: 12, color: 'var(--text-primary)' }}>{comment.author}</strong>
                  <time style={{ fontSize: 10.5, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                    {new Date(comment.createdAt).toLocaleString('nl-NL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
                  </time>
                </div>
                <p style={{ margin: 0, whiteSpace: 'pre-wrap', fontSize: 13, lineHeight: 1.5, color: 'var(--text-secondary)' }}>{comment.body}</p>
              </article>
            ))}
          </div>
        )}
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(140px, 220px) 1fr', gap: 10, alignItems: 'start' }}>
          <input value={commentAuthor} onChange={event => setCommentAuthor(event.target.value)} maxLength={80}
            placeholder="Naam (optioneel)" aria-label="Naam"
            style={{ width: '100%', padding: '10px 11px', border: '1px solid var(--border)', borderRadius: 6, background: 'var(--bg-card)', color: 'var(--text-primary)', font: 'inherit', fontSize: 12 }} />
          <div>
            <textarea value={commentBody} onChange={event => setCommentBody(event.target.value)} maxLength={2000}
              placeholder="Bijvoorbeeld: kloppen de uren van 14 oktober?" aria-label="Vraag of opmerking"
              style={{ width: '100%', minHeight: 86, resize: 'vertical', padding: '10px 11px', border: '1px solid var(--border)', borderRadius: 6, background: 'var(--bg-card)', color: 'var(--text-primary)', font: 'inherit', fontSize: 12, lineHeight: 1.45 }} />
            {commentError && <div role="alert" style={{ marginTop: 6, fontSize: 11, color: 'var(--danger)' }}>{commentError}</div>}
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 8 }}>
              <button onClick={submitComment} disabled={!commentBody.trim() || commentSaving}
                style={{ padding: '8px 14px', border: 0, borderRadius: 6, background: color, color: '#fff', fontSize: 12, fontWeight: 700, cursor: commentBody.trim() && !commentSaving ? 'pointer' : 'default', opacity: commentBody.trim() && !commentSaving ? 1 : 0.5 }}>
                {commentSaving ? 'Opslaan…' : 'Reactie plaatsen'}
              </button>
            </div>
          </div>
        </div>
      </section>

      <footer style={{ marginTop: 40, paddingTop: 16, borderTop: '1px solid var(--border-light)', fontSize: 11, color: 'var(--text-muted)', textAlign: 'center' }}>
        Read-only deelweergave · gegenereerd door Yoko Planner · interne notities, contactgegevens en links worden niet getoond
      </footer>
    </main>
  )
}

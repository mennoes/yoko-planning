'use client'
import { useCategories } from '@/components/useCategories'

import { useState, useRef, useCallback, useEffect } from 'react'
import { usePathname } from 'next/navigation'
import { createPortal } from 'react-dom'
import Link from 'next/link'
import contactsData from '@/data/contacts.json'
import teamData     from '@/data/team.json'
import { useTeam }  from '@/components/TeamContext'
import { isDemoPath } from '@/lib/demoRoute'
import { DEMO_CONTACT_GROUPS } from '@/lib/demoTeamFixtures'
import { useTeamPhotos } from '@/components/TeamPhotosContext'
import { useProfile }    from '@/components/ProfileContext'
import { UserAvatar }    from '@/components/UserAvatar'
import { useTeamGroups } from '@/components/useTeamGroups'
import { useActiveFreelancers } from '@/components/useActiveFreelancers'
import { isBaseSectionId } from '@/lib/teamGroups'
import { FREELANCER_ACTIVE_DAYS } from '@/lib/freelancerActivity'
import { supabase }      from '@/lib/supabase'
import {
  loadProfileDaysOff, setProfileDaysOff, onProfileDaysOffChange, pullProfileDaysOff,
} from '@/lib/profileDaysOff'
import { IconUsers, IconSearch } from '@/components/Icon'
import {
  getContacts, saveContacts, onContactsChange,
  type ContactGroup as StoredGroup,
} from '@/lib/teamPageStore'
import { loadCapacities, setCapacity, onCapacitiesChange, pullCapacities } from '@/lib/capacitiesStore'
import { addExtra, removeExtra, listExtras, onTeamUpdate } from '@/lib/teamExtras'
// ─── Contacts types ───────────────────────────────────────────────────────────
type Contact = { id: string; name: string; role: string; email: string; phone: string; daysOff?: string[]; inactive?: boolean }
type Group   = { id: string; name: string; color: string; contacts: Contact[] }

// ─── Photo cropper ────────────────────────────────────────────────────────────
function PhotoCropper({ src, onDone, onCancel }: {
  src: string; onDone: (dataUrl: string) => void; onCancel: () => void
}) {
  const [zoom, setZoom]   = useState(1)
  const [pos,  setPos]    = useState({ x: 0, y: 0 })
  const dragRef = useRef<{ sx: number; sy: number; ox: number; oy: number } | null>(null)
  const SIZE = 200

  function startDrag(e: React.MouseEvent) {
    e.preventDefault()
    dragRef.current = { sx: e.clientX, sy: e.clientY, ox: pos.x, oy: pos.y }
    function onMove(ev: MouseEvent) {
      if (!dragRef.current) return
      setPos({ x: dragRef.current.ox + ev.clientX - dragRef.current.sx, y: dragRef.current.oy + ev.clientY - dragRef.current.sy })
    }
    function onUp() { dragRef.current = null; window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp) }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  const containerRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const handler = (e: WheelEvent) => {
      e.preventDefault()
      setZoom(z => Math.min(4, Math.max(0.5, z - e.deltaY * 0.002)))
    }
    el.addEventListener('wheel', handler, { passive: false })
    return () => el.removeEventListener('wheel', handler)
  }, [])

  function crop() {
    const canvas = document.createElement('canvas')
    canvas.width  = 200; canvas.height = 200
    const ctx = canvas.getContext('2d')!
    const img = new window.Image()
    img.onload = () => {
      const displayW = img.naturalWidth  * zoom
      const displayH = img.naturalHeight * zoom
      const offsetX  = (SIZE / 2 - displayW / 2) + pos.x
      const offsetY  = (SIZE / 2 - displayH / 2) + pos.y
      const scale    = img.naturalWidth  / displayW
      const srcX     = -offsetX * scale
      const srcY     = -offsetY * scale
      const srcW     = SIZE * scale
      const srcH     = SIZE * scale
      ctx.drawImage(img, srcX, srcY, srcW, srcH, 0, 0, 200, 200)
      onDone(canvas.toDataURL('image/jpeg', 0.85))
    }
    img.src = src
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14 }}>
      <div ref={containerRef}
        onMouseDown={startDrag}
        style={{
          width: SIZE, height: SIZE, borderRadius: '50%', overflow: 'hidden',
          cursor: 'grab', userSelect: 'none', border: '2px solid var(--accent)',
          background: `var(--bg-hover) url(${src}) no-repeat`,
          backgroundSize: `${Math.round(zoom * 100)}%`,
          backgroundPosition: `calc(50% + ${pos.x}px) calc(50% + ${pos.y}px)`,
        }} />
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--text-muted)' }}>
        <IconSearch size={14} />
        <input type="range" min={0.5} max={4} step={0.05} value={zoom} onChange={e => setZoom(+e.target.value)}
          style={{ width: 100 }} />
        <span>{Math.round(zoom * 100)}%</span>
      </div>
      <p style={{ margin: 0, fontSize: 11, color: 'var(--text-muted)' }}>Sleep om te positioneren · scroll om in te zoomen</p>
      <div style={{ display: 'flex', gap: 8 }}>
        <button onClick={onCancel} style={cancelBtnStyle}>Annuleren</button>
        <button onClick={crop} style={saveBtnStyle}>Opslaan</button>
      </div>
    </div>
  )
}

// ─── Team member card ─────────────────────────────────────────────────────────
const DAY_LABELS_SHORT = ['M', 'D', 'W', 'D', 'V']
const DAY_KEYS         = ['mon', 'tue', 'wed', 'thu', 'fri'] as const

function TeamMemberCard({ member, capacity, daysOff, compact, onDaysOffChange, onCapacityChange }: {
  member: { id: string; name: string; color?: string; email?: string; weeklyCapacity?: number }
  capacity: number
  daysOff: string[]
  compact?: boolean
  onDaysOffChange: (next: string[]) => void
  onCapacityChange: (cap: number) => void
}) {
  // Compact-modus (freelancers): half-size kaart. Alle maatvoeringen
  // schalen mee zodat 't visueel duidelijk een 'minder prominente' rij is.
  const AV     = compact ? 40 : 72
  const CARD_W = compact ? 88 : 140
  const CARD_P = compact ? '10px 8px' : '20px 16px'
  const DOT    = compact ? 12 : 18
  const NAME_FS = compact ? 11 : 13.5
  const CAP_FS  = compact ? 10 : 11.5
  const { setPhoto }            = useTeamPhotos()
  const { profile }             = useProfile()
  const isMe    = profile?.memberId === member.id
  const [capEdit, setCapEdit] = useState(false)
  const [capDraft, setCapDraft] = useState(String(capacity))
  useEffect(() => { if (!capEdit) setCapDraft(String(capacity)) }, [capacity, capEdit])

  const [cropSrc,   setCropSrc]   = useState<string | null>(null)
  const [hover,     setHover]     = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0]
    if (!f) return
    const reader = new FileReader()
    reader.onload = ev => setCropSrc(ev.target?.result as string)
    reader.readAsDataURL(f)
    e.target.value = ''
  }

  return (
    <div style={{
      display: 'flex', flexDirection: 'column', alignItems: 'center', gap: compact ? 6 : 10,
      padding: CARD_P, background: 'var(--bg-card)', border: '1px solid var(--border)',
      borderRadius: 12, width: CARD_W, flexShrink: 0,
    }}>
      {cropSrc ? (
        <PhotoCropper src={cropSrc} onCancel={() => setCropSrc(null)}
          onDone={url => { setPhoto(member.id, url); setCropSrc(null) }} />
      ) : (
        <>
          {/* Avatar */}
          <div style={{ position: 'relative', flexShrink: 0 }}
            onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
            <Link href={`/profile/${encodeURIComponent(member.id)}`} aria-label={`Bekijk profiel van ${member.name}`}
              title={`Bekijk profiel van ${member.name}`}
              style={{ display: 'block', width: AV, height: AV, borderRadius: '50%', position: 'relative' }}>
              <UserAvatar memberId={member.id} size={AV} />
            </Link>
            {hover && !isMe && (
              <button onClick={() => fileRef.current?.click()} aria-label={`Foto van ${member.name} wijzigen`}
                title="Foto wijzigen" style={{
                position: 'absolute', right: -5, bottom: -5, width: compact ? 21 : 25, height: compact ? 21 : 25,
                borderRadius: '50%', border: '1px solid var(--border)', cursor: 'pointer',
                background: 'var(--bg-card)', color: 'var(--text-primary)', fontSize: compact ? 10 : 12,
                display: 'flex', alignItems: 'center', justifyContent: 'center',
              }}>📷</button>
            )}
          </div>

          <input ref={fileRef} type="file" accept="image/*" onChange={onFile} style={{ display: 'none' }} />

          {/* Name + capacity (capacity is inline-editable + gedeeld met Planning) */}
          <div style={{ textAlign: 'center' }}>
            <Link href={`/profile/${encodeURIComponent(member.id)}`} title={`Bekijk profiel van ${member.name}`}
              style={{ display: 'block', fontSize: NAME_FS, fontWeight: 700, color: 'var(--text-primary)', lineHeight: 1.2, textDecoration: 'none' }}>{member.name}</Link>
            {capEdit ? (
              <input autoFocus type="number" min={0} value={capDraft}
                onChange={e => setCapDraft(e.target.value)}
                onBlur={() => { const n = Math.max(0, parseFloat(capDraft) || 0); onCapacityChange(n); setCapEdit(false) }}
                onKeyDown={e => {
                  if (e.key === 'Enter') { const n = Math.max(0, parseFloat(capDraft) || 0); onCapacityChange(n); setCapEdit(false) }
                  if (e.key === 'Escape') { setCapDraft(String(capacity)); setCapEdit(false) }
                }}
                style={{ width: 70, marginTop: 4, padding: '3px 6px', fontSize: 12, textAlign: 'center',
                  background: 'var(--bg-base)', border: '1px solid var(--accent)', borderRadius: 4,
                  color: 'var(--text-primary)', outline: 'none' }} />
            ) : (
              <button onClick={() => setCapEdit(true)} title="Klik om uren/week te wijzigen"
                style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '2px 6px', marginTop: 2,
                  fontSize: CAP_FS, color: 'var(--text-secondary)', fontWeight: 600, borderRadius: 4 }}
                onMouseEnter={e => (e.currentTarget.style.background = 'var(--bg-hover)')}
                onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}>
                {capacity}u/week
              </button>
            )}
          </div>
          {/* Werkdagen-rij: 5 dots (Ma-Vr). Klik op een dag → toggle
              werkdag/vrij voor dít teamlid. Schrijft direct naar
              profiles.days_off in Supabase — workload-calc pikt 't via
              dezelfde tabel op, dus alles is meteen consistent. */}
          <div style={{ display: 'flex', gap: 4, marginTop: 4 }}
            title="Klik op een dag om te wisselen tussen werkdag/vrije dag">
            {DAY_KEYS.map((k, i) => {
              const isOff = daysOff.includes(k)
              return (
                <button key={k}
                  onClick={() => {
                    const next = isOff ? daysOff.filter(d => d !== k) : [...daysOff, k]
                    onDaysOffChange(next)
                  }}
                  title={`${DAY_LABELS_SHORT[i]} · ${isOff ? 'vrij — klik om werkdag te maken' : 'werkdag — klik om vrij te maken'}`}
                  style={{
                    width: DOT, height: DOT, borderRadius: 4,
                    background: isOff ? 'var(--overlay-faint)' : (member.color ?? 'var(--accent)') + 'cc',
                    color: isOff ? 'var(--text-muted)' : '#fff',
                    fontSize: compact ? 8 : 9, fontWeight: 700,
                    border: 'none', cursor: 'pointer', padding: 0,
                    display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                    opacity: isOff ? 0.5 : 1,
                    transition: 'opacity 0.12s',
                  }}>{DAY_LABELS_SHORT[i]}</button>
              )
            })}
          </div>
        </>
      )}
    </div>
  )
}

// ─── Contact avatar ───────────────────────────────────────────────────────────
function Avatar({ name, color }: { name: string; color: string }) {
  const initials = name.split(' ').map(w => w[0]).slice(0, 2).join('').toUpperCase()
  return (
    <div style={{
      width: 32, height: 32, borderRadius: '50%', flexShrink: 0,
      background: color + '25', border: `2px solid ${color}`,
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      fontSize: 11, fontWeight: 700, color,
    }}>{initials}</div>
  )
}

// ─── Contact group ────────────────────────────────────────────────────────────
function ContactGroup({ group, onChange }: {
  group: Group
  onChange: (g: Group) => void
}) {
  const folds = useCategories('contacts:'+group.id)
  const collapsed = folds.closed('contacts')
  const [inactiveOpen, setInactiveOpen] = useState(false)
  const activeContacts = group.contacts.filter(c => !c.inactive)
  const inactiveContacts = group.contacts.filter(c => c.inactive)
  function updateContact(id: string, patch: Partial<Contact>) {
    onChange({ ...group, contacts: group.contacts.map(c => c.id === id ? { ...c, ...patch } : c) })
  }
  function deleteContact(id: string) {
    const c = group.contacts.find(x => x.id === id)
    if (c && c.name && !confirm(`'${c.name}' verwijderen?`)) return
    onChange({ ...group, contacts: group.contacts.filter(c => c.id !== id) })
  }
  function addContact() {
    onChange({ ...group, contacts: [...group.contacts, { id: `c_${Date.now()}`, name: '', role: '', email: '', phone: '', daysOff: [], inactive: false }] })
  }

  return (
    <div style={{ marginBottom: 24 }}>
      <div style={{
        display: 'flex', alignItems: 'center', gap: 8,
        padding: '8px 14px', borderLeft: `4px solid ${group.color}`,
        background: 'var(--overlay-subtle)', cursor: 'pointer',
      }} onClick={() => { folds.setClosed('contacts',!collapsed); setInactiveOpen(false) }}>
        <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{collapsed ? '▶' : '▼'}</span>
        <span style={{ fontSize: 14, fontWeight: 700, color: group.color }}>{group.name}</span>
        <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{activeContacts.length} actief{inactiveContacts.length > 0 ? ` · ${inactiveContacts.length} inactief` : ''}</span>
      </div>

      {!collapsed && (
        <div style={{ borderLeft: `4px solid ${group.color}` }}>
          <div style={{
            display: 'grid', gridTemplateColumns: '1fr 160px 220px 160px 36px',
            background: 'var(--bg-hover)', borderBottom: '1px solid var(--border)',
          }}>
            {['Naam', 'Functie', 'E-mail', 'Telefoon', ''].map((h, i) => (
              <div key={h || `e-${i}`} style={{
                padding: '6px 14px', fontSize: 11, fontWeight: 700,
                color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.05em',
                borderLeft: i > 0 ? '1px solid var(--border)' : 'none',
              }}>{h}</div>
            ))}
          </div>
          {activeContacts.map(contact => (
            <ContactRow key={contact.id} contact={contact} color={group.color}
              onUpdate={u => updateContact(contact.id, u)}
              onDelete={() => deleteContact(contact.id)} />
          ))}
          <div style={{ padding: '8px 14px' }}>
            <button onClick={addContact}
              style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', fontSize: 12, padding: 0 }}
              onMouseEnter={e => (e.currentTarget.style.color = 'var(--text-secondary)')}
              onMouseLeave={e => (e.currentTarget.style.color = 'var(--text-muted)')}>
              + Voeg contact toe
            </button>
          </div>
          {inactiveContacts.length > 0 && (
            <div style={{ borderTop: '1px solid var(--border)' }}>
              <button type="button" aria-expanded={inactiveOpen}
                onClick={() => setInactiveOpen(open => !open)}
                style={{ width: '100%', padding: '10px 14px', display: 'flex', gap: 8,
                  alignItems: 'center', background: 'var(--bg-hover)', border: 'none',
                  color: 'var(--text-secondary)', cursor: 'pointer', textAlign: 'left', fontSize: 12, fontWeight: 700 }}>
                <span aria-hidden="true">{inactiveOpen ? '▼' : '▶'}</span>
                Inactief · {inactiveContacts.length}
              </button>
              {inactiveOpen && inactiveContacts.map(contact => (
                <ContactRow key={contact.id} contact={contact} color={group.color}
                  onUpdate={u => updateContact(contact.id, u)}
                  onDelete={() => deleteContact(contact.id)} />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function ContactRow({ contact, color, onUpdate, onDelete }: {
  contact: Contact; color: string
  onUpdate: (u: Partial<Contact>) => void
  onDelete: () => void
}) {
  const [hover, setHover] = useState(false)
  return (
    <div style={{
      borderBottom: '1px solid var(--border)',
      background: hover ? 'var(--overlay-hover)' : 'transparent', transition: 'background 0.1s',
    }} onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 160px 220px 160px 36px', alignItems: 'center', minHeight: 44 }}>
      <div style={{ padding: '6px 14px', display: 'flex', alignItems: 'center', gap: 10 }}>
        <Avatar name={contact.name} color={color} />
        <InlineField value={contact.name} placeholder="Naam" onSave={v => onUpdate({ name: v })}
          style={{ fontSize: 13.5, fontWeight: 500, color: 'var(--text-primary)', flex: 1 }} />
      </div>
      <div style={{ padding: '6px 14px', borderLeft: '1px solid var(--border)' }}>
        <InlineField value={contact.role} placeholder="Functie" onSave={v => onUpdate({ role: v })}
          style={{ fontSize: 13, color: 'var(--text-secondary)' }} />
      </div>
      <div style={{ padding: '6px 14px', borderLeft: '1px solid var(--border)' }}>
        <InlineField value={contact.email} placeholder="E-mail" type="email" onSave={v => onUpdate({ email: v })}
          style={{ fontSize: 13, color: contact.email ? 'var(--blue)' : 'var(--text-muted)' }} />
      </div>
      <div style={{ padding: '6px 14px', borderLeft: '1px solid var(--border)' }}>
        <InlineField value={contact.phone} placeholder="Telefoon" onSave={v => onUpdate({ phone: v })}
          style={{ fontSize: 13, color: 'var(--text-secondary)' }} />
      </div>
      <div style={{ borderLeft: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%' }}>
        {hover && (
          <button onClick={onDelete} title="Contact verwijderen"
            style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', fontSize: 17, lineHeight: 1, padding: '2px 6px', borderRadius: 3 }}
            onMouseEnter={e => (e.currentTarget.style.color = 'var(--red, #e2445c)')}
            onMouseLeave={e => (e.currentTarget.style.color = 'var(--text-muted)')}>×</button>
        )}
      </div>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6,
        padding: '5px 14px 9px 56px', borderTop: '1px solid var(--border-light)', fontSize: 11 }}>
        <span style={{ color: 'var(--text-muted)', marginRight: 4 }}>Werkt niet op:</span>
        {DAY_KEYS.map((day, index) => {
          const selected = (contact.daysOff ?? []).includes(day)
          return <button key={day} type="button" aria-pressed={selected}
            title={`${contact.name || 'Contact'} werkt ${selected ? 'niet' : 'wel'} op ${['maandag', 'dinsdag', 'woensdag', 'donderdag', 'vrijdag'][index]}`}
            onClick={() => onUpdate({ daysOff: selected
              ? (contact.daysOff ?? []).filter(d => d !== day)
              : [...(contact.daysOff ?? []), day] })}
            style={{ minWidth: 27, height: 24, padding: '0 5px', borderRadius: 5,
              border: selected ? '1px solid var(--accent)' : '1px solid var(--border)',
              background: selected ? 'var(--accent)' : 'var(--bg-card)',
              color: selected ? '#fff' : 'var(--text-secondary)', cursor: 'pointer', fontSize: 11, fontWeight: 700 }}>
            {['Ma', 'Di', 'Wo', 'Do', 'Vr'][index]}
          </button>
        })}
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, marginLeft: 'auto', color: 'var(--text-muted)' }}>
          Status
          <select value={contact.inactive ? 'inactive' : 'active'}
            aria-label={`Status van ${contact.name || 'contact'}`}
            onChange={e => onUpdate({ inactive: e.target.value === 'inactive' })}
            style={{ padding: '3px 7px', borderRadius: 5, border: '1px solid var(--border)',
              background: 'var(--bg-card)', color: 'var(--text-primary)', fontSize: 11, cursor: 'pointer' }}>
            <option value="active">Actief</option>
            <option value="inactive">Inactief</option>
          </select>
        </label>
      </div>
    </div>
  )
}

// Klik op tekst → input; Enter/blur slaat op, Escape annuleert.
function InlineField({ value, placeholder, onSave, style, type = 'text' }: {
  value: string; placeholder: string; onSave: (v: string) => void
  style?: React.CSSProperties
  type?: 'text' | 'email' | 'tel'
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(value)
  useEffect(() => { if (!editing) setDraft(value) }, [value, editing])
  if (editing) return (
    <input autoFocus type={type} value={draft}
      onChange={e => setDraft(e.target.value)}
      onBlur={() => { onSave(draft); setEditing(false) }}
      onKeyDown={e => {
        if (e.key === 'Enter') { onSave(draft); setEditing(false) }
        if (e.key === 'Escape') { setDraft(value); setEditing(false) }
      }}
      placeholder={placeholder}
      style={{ width: '100%', boxSizing: 'border-box',
        padding: '4px 6px', background: 'var(--bg-base)', border: '1px solid var(--accent)',
        borderRadius: 4, color: 'var(--text-primary)', outline: 'none', ...style, fontWeight: 500 }} />
  )
  return (
    <span onClick={() => setEditing(true)} title="Klik om te bewerken"
      style={{ cursor: 'text', display: 'inline-block', padding: '2px 0', minHeight: 18, ...style }}>
      {value || <span style={{ color: 'var(--text-muted)' }}>{placeholder}</span>}
    </span>
  )
}

// Legacy AddMemberModal volledig verwijderd — /team-admin is de enige
// plek voor team-beheer. Onderstaand placeholder zodat eventuele
// resterende verwijzingen niet onverwacht falen, maar 't bestand bevat
// 'm niet meer als gebruikt component.


// ─── Page ─────────────────────────────────────────────────────────────────────
export default function TeamPage() {
  const folds = useCategories('team')
  // /demo draait exact deze pagina. De stores weten zelf al dat ze dan
  // naar 'yoko-demo-*'-sleutels moeten schrijven en hun Supabase-calls
  // moeten overslaan (zie lib/demoRoute.ts). Wat hier nog moet: niet
  // terugvallen op de echte namen uit data/team.json en data/contacts.json,
  // en doorlinken naar de demo-versie van team beheren.
  const isDemo = isDemoPath(usePathname())

  // Live team-leden uit Supabase voor de kind-indeling (yoko/freelance).
  // Bij ontbreken vallen we terug op YOKO_IDS-set; zie de render hieronder.
  const { members: liveMembers } = useTeam()
  const {
    groups: teamGroups, sections: teamSections,
    moveGroup: moveTeamGroup, canMoveGroup: canMoveTeamGroup,
  } = useTeamGroups()
  // Wie heeft er in de afgelopen of komende drie weken werk bij ons? Dat
  // bepaalt of een freelancer onder Freelancers of onder Inactief team
  // staat — precies zoals in de planning.
  const { activeIds: activeFreelancerIds, geladen: activiteitGeladen } = useActiveFreelancers()
  const [volgordeFout, setVolgordeFout] = useState<string | null>(null)
  // Capaciteiten zijn gedeeld met de Planning-pagina via localStorage; we
  // luisteren ook live mee zodat een aanpassing in Planning hier direct
  // doorkomt (en andersom).
  const initialCaps: Record<string, number> = Object.fromEntries(
    (isDemo ? [] : teamData.members).map(m => [m.id, m.weeklyCapacity ?? 0])
  )
  const [caps, setCaps] = useState<Record<string, number>>(initialCaps)
  useEffect(() => {
    const refresh = () => {
      const ov = loadCapacities()
      setCaps({ ...initialCaps, ...ov })
    }
    refresh()
    void pullCapacities().then(refresh)
    return onCapacitiesChange(refresh)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Trigger om de page te herrenderen wanneer iemand een lid toevoegt of
  // verwijdert via onze /team UI (mutatie op teamData.members gebeurt al
  // door de store; deze counter zorgt voor de React re-render).
  const [, bumpRender] = useState(0)
  useEffect(() => onTeamUpdate(() => bumpRender(x => x + 1)), [])
  const extraIds = new Set(listExtras().map(e => e.id))

  // Werkdagen per teamlid: PRIMAIR uit team_capacities.days_off (int[],
  // ISO weekday). Geen auth-FK dus werkt voor iedereen — ook Manuel en
  // Werkdagen leest PRIMAIR uit localStorage (lib/profileDaysOff) — geen
  // Supabase-schema-dependency, dus werkt voor élk teamlid direct, ook
  // wanneer de team_capacities.days_off kolom nog niet via SQL is
  // aangemaakt. Cross-device sync gebeurt best-effort via Supabase als
  // de kolom er WEL is.
  const ISO_TO_DAY: Record<number, string> = { 1: 'mon', 2: 'tue', 3: 'wed', 4: 'thu', 5: 'fri', 6: 'sat', 7: 'sun' }
  const [daysOffByMember, setDaysOffByMember] = useState<Record<string, string[]>>({})
  useEffect(() => {
    const refresh = () => {
      const isoMap = loadProfileDaysOff()
      const map: Record<string, string[]> = {}
      for (const [mid, iso] of Object.entries(isoMap)) {
        if (mid.startsWith('name:')) continue  // skip naam-keys uit de lookup
        map[mid] = iso.map(n => ISO_TO_DAY[n]).filter(Boolean)
      }
      setDaysOffByMember(map)
    }
    refresh()
    // BACKFILL: voor bestaande entries die nog GEEN naam-key hebben,
    // schrijf 'm alsnog mee op basis van de live-team-info. Zo wordt
    // de id-mismatch tussen /team en /home eenmalig achteraf gerepareerd.
    {
      const cache = loadProfileDaysOff()
      for (const m of liveMembers) {
        const ids = [m.id]
        const nk = `name:${m.name.toLowerCase().replace(/[^a-z0-9]/g, '')}`
        if (cache[nk]) continue
        for (const id of ids) {
          if (Array.isArray(cache[id]) && cache[id].length > 0) {
            setProfileDaysOff(id, cache[id], m.name)
            break
          }
        }
      }
    }
    const off = onProfileDaysOffChange(refresh)
    // Eénmalig: pull eventuele bestaande Supabase-data om de cache te
    // seeden. Faalt silent als kolom ontbreekt.
    pullProfileDaysOff().catch(() => {}).then(() => refresh())
    return off
  }, [])

  // Contacts leven in localStorage (override op data/contacts.json) en
  // worden via een custom event live ge-sync'd binnen dezelfde browser.
  const initialGroups = (isDemo ? DEMO_CONTACT_GROUPS : contactsData.groups) as unknown as Group[]
  const [groups, setGroups] = useState<Group[]>(initialGroups)
  useEffect(() => {
    const refresh = () => setGroups(getContacts(initialGroups as unknown as StoredGroup[]) as unknown as Group[])
    refresh()
    return onContactsChange(refresh)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  function updateGroup(next: Group) {
    const updated = groups.map(g => g.id === next.id ? next : g)
    setGroups(updated)
    saveContacts(updated as unknown as StoredGroup[])
  }

  return (
    <div style={{ padding: '32px 32px 64px' }}>
      <div style={{ marginBottom: 28 }}>
        <h1 style={{ fontSize: 28, fontWeight: 700, color: 'var(--text-primary)', margin: '0 0 4px', letterSpacing: '-0.02em', display: 'flex', alignItems: 'center', gap: 12 }}>
          <IconUsers size={26} />Team
        </h1>
      </div>

      {/* ── Yoko team ── */}
      <div style={{ marginBottom: 40 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
          <div style={{ fontSize: 12, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.07em', color: 'var(--text-muted)' }}>
            {/* Niet 'Studio Yoko': dat is nu één van de secties hieronder,
                en die hoeft niet meer bovenaan te staan. */}
            Mensen
          </div>
          <div style={{ flex: 1, height: 1, background: 'var(--border-light)' }} />
          <Link href={isDemo ? "/demo/team-admin" : "/team-admin"}
            style={{ padding: '6px 12px', borderRadius: 7, border: '1px solid var(--border)',
              background: 'var(--bg-card)', color: 'var(--text-secondary)',
              fontSize: 12.5, fontWeight: 600, cursor: 'pointer', textDecoration: 'none',
              display: 'inline-flex', alignItems: 'center', gap: 6 }}
            onMouseEnter={e => (e.currentTarget.style.background = 'var(--bg-hover)')}
            onMouseLeave={e => (e.currentTarget.style.background = 'var(--bg-card)')}>
            ⚙ Beheer team
          </Link>
        </div>
        {(() => {
          // Bron-lijst: live team_members uit Supabase aangevuld met
          // teamData.members die nog niet in de DB staan (legacy/fallback).
          // Resultaat: alles wat via /team-admin OF de + Lid toevoegen-modal
          // is aangemaakt verschijnt hier zonder redeploy.
          const YOKO_IDS = new Set(['menno','vincent','odette','anne-fleur','kars'])
          type Card = { id: string; name: string; color?: string; email?: string; weeklyCapacity?: number }
          const seen = new Set<string>()
          const all: Card[] = []
          for (const m of liveMembers) {
            if (m.hidden) continue
            if (m.id === 'unassigned') continue
            seen.add(m.id)
            all.push({ id: m.id, name: m.name, color: m.color, email: m.email, weeklyCapacity: m.weeklyCapacity })
          }
          for (const m of (isDemo ? [] : teamData.members)) {
            if (seen.has(m.id) || m.id === 'unassigned') continue
            seen.add(m.id)
            all.push({ id: m.id, name: m.name, color: m.color, email: m.email, weeklyCapacity: m.weeklyCapacity })
          }
          const kindOf = (id: string): 'yoko' | 'freelance' | 'unassigned' => {
            const fromDb = liveMembers.find(lm => lm.id === id)?.kind
            if (fromDb) return fromDb
            if (id === 'unassigned') return 'unassigned'
            return YOKO_IDS.has(id) ? 'yoko' : 'freelance'
          }
          // Eigen team: het handmatige vinkje beslist — iemand die weggaat
          // is weg, ook in een week zonder geplande uren. Beheren (aan/uit)
          // gaat via Team beheren, net als de Yoko/Freelance-indeling zelf.
          //
          // Freelancers: het werk beslist, zoals in de planning. Werk in de
          // afgelopen of komende drie weken → Freelancers, anders Inactief
          // team. Zolang de agenda's nog niet binnen zijn verhuizen we
          // niemand; anders staat iedereen eerst even onder Inactief.
          const isInactive = (id: string) => {
            if (kindOf(id) === 'freelance') {
              return activiteitGeladen && !activeFreelancerIds.has(id)
            }
            return !!liveMembers.find(lm => lm.id === id)?.inactive
          }
          const groupedIds    = new Set(teamGroups.flatMap(group => group.memberIds))
          const groupedCards  = teamGroups.map(group => ({
            group,
            cards: group.memberIds
              .map(id => all.find(member => member.id === id))
              .filter((member): member is Card => !!member && !isInactive(member.id)),
          }))
          const yokoCards     = all.filter(m => kindOf(m.id) === 'yoko' && !isInactive(m.id) && !groupedIds.has(m.id))
          const freeCards     = all.filter(m => kindOf(m.id) === 'freelance' && !isInactive(m.id) && !groupedIds.has(m.id))
          const inactiveCards = all.filter(m => isInactive(m.id))

          const DAY_TO_ISO: Record<string, number> = { mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6, sun: 7 }
          const saveDaysOff = async (memberId: string, next: string[], memberName?: string) => {
            // PRIMAIR: schrijf naar localStorage (profileDaysOff cache)
            // — instant persist, geen Supabase-schema-dependency, werkt
            // direct ongeacht of de team_capacities.days_off kolom al
            // is aangemaakt. Optimistic UI komt automatisch via
            // onProfileDaysOffChange-subscribe. Geeft naam mee zodat
            // ie ook onder een naam-key bewaard wordt (id-mismatch
            // tussen /team en /home wordt zo overbrugd).
            const iso = next.map(d => DAY_TO_ISO[d]).filter((n): n is number => !!n)
            setProfileDaysOff(memberId, iso, memberName)
            // BEST-EFFORT: ook naar Supabase pushen voor cross-device
            // sync. Faalt silent als de days_off-kolom nog niet bestaat.
            if (!supabase) return
            const sess = await supabase.auth.getSession()
            const token = sess.data.session?.access_token
            if (!token) return
            fetch('/api/team/days-off', {
              method: 'POST',
              headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
              body: JSON.stringify({ memberId, daysOff: next }),
            }).catch(() => {})  // silent — localStorage is bron-van-waarheid
          }
          const renderCard = (m: Card, compact: boolean) => (
            <div key={m.id} style={{ position: 'relative' }}>
              <TeamMemberCard member={m}
                capacity={caps[m.id] ?? m.weeklyCapacity ?? 0}
                daysOff={daysOffByMember[m.id] ?? []}
                compact={compact}
                onDaysOffChange={next => saveDaysOff(m.id, next, m.name)}
                onCapacityChange={cap => { setCaps(p => ({ ...p, [m.id]: cap })); setCapacity(m.id, cap) }} />
              {extraIds.has(m.id) && (
                <button onClick={() => {
                  if (confirm(`'${m.name}' verwijderen?`)) removeExtra(m.id)
                }} title="Lid verwijderen"
                  style={{ position: 'absolute', top: 6, right: 6, width: 22, height: 22, borderRadius: '50%',
                    background: 'rgba(0,0,0,0.45)', color: '#fff', border: 'none', cursor: 'pointer',
                    fontSize: 14, lineHeight: 1, padding: 0,
                    display: 'flex', alignItems: 'center', justifyContent: 'center' }}>×</button>
              )}
            </div>
          )

          // De pijltjes verschuiven een sectie in dezelfde lijst die de
          // planning en de to do's gebruiken — wat je hier omhoog zet staat
          // daar ook bovenaan.
          const sectieKnoppen = (sectionId: string) => ([-1, 1] as const).map(richting => {
            const kan = canMoveTeamGroup(sectionId, richting)
            return (
              <button key={richting} onClick={() => {
                  if (!kan) return
                  // Een mislukte opslag mag niet lijken op 'er gebeurt
                  // niets': dan klik je tien keer en verandert er nooit wat.
                  void moveTeamGroup(sectionId, richting).then(reden => setVolgordeFout(reden))
                }}
                disabled={!kan}
                title={kan
                  ? (richting === -1 ? 'Omhoog' : 'Omlaag')
                  : (richting === -1 ? 'Staat al bovenaan' : 'Staat al onderaan')}
                style={{ border: 0, background: 'transparent', fontSize: 13, lineHeight: 1, padding: '2px 3px',
                  cursor: kan ? 'pointer' : 'default',
                  color: kan ? 'var(--text-muted)' : 'var(--border-strong)', opacity: kan ? 1 : 0.6 }}>
                {richting === -1 ? '↑' : '↓'}
              </button>
            )
          })

          const sectieKop = (sectionId: string, naam: string, aantal: number, kleur?: string) => (
            <div className={folds.header(sectionId)} style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 10.5, fontWeight: 700,
              textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--text-muted)', margin: '4px 0 10px' }}>
              {kleur && <span style={{ width: 9, height: 9, borderRadius: '50%', background: kleur, flexShrink: 0 }} />}
              {folds.button(sectionId,naam,naam+' · '+aantal)}
              <span style={{ display: 'flex', gap: 2 }}>{sectieKnoppen(sectionId)}</span>
            </div>
          )

          // Eén lijst, één volgorde: Studio Yoko, je eigen teams,
          // Freelancers en Inactief team zijn hier dezelfde soort sectie,
          // dus ze zijn allemaal te verplaatsen. Eerder stond de volgorde
          // hard in de JSX en deed deze pagina niets met wat je in de
          // planning had ingesteld.
          const sectie = (sectionId: string, naam: string): React.ReactNode => {
            if (!isBaseSectionId(sectionId)) {
              const eigen = groupedCards.find(entry => entry.group.id === sectionId)
              if (!eigen) return null
              const { group, cards } = eigen
              return (
                <div key={group.id} style={{ marginBottom: 24 }}>
                  {sectieKop(group.id, group.name, cards.length, group.color)}
                  {cards.length > 0 ? (
                    <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
                      {cards.map(m => renderCard(m, false))}
                    </div>
                  ) : (
                    <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Nog geen teamleden in deze groep.</div>
                  )}
                </div>
              )
            }
            if (sectionId === '__yoko__') {
              return (
                <div key="yoko" style={{ marginBottom: 24 }}>
                  {sectieKop(sectionId, naam, yokoCards.length)}
                  <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
                    {yokoCards.map(m => renderCard(m, false))}
                  </div>
                </div>
              )
            }
            if (sectionId === '__freelance__') {
              if (freeCards.length === 0) return null
              return (
                <div key="freelance" style={{ marginBottom: 24 }}>
                  {sectieKop(sectionId, naam, freeCards.length)}
                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                    {freeCards.map(m => renderCard(m, true))}
                  </div>
                </div>
              )
            }
            if (sectionId === '__inactive__') {
              if (inactiveCards.length === 0) return null
              return (
                <div key="inactive" style={{ marginBottom: 24 }}>
                  {sectieKop(sectionId, naam, inactiveCards.length)}
                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', opacity: 0.7 }}>
                    {inactiveCards.map(m => renderCard(m, true))}
                  </div>
                </div>
              )
            }
            // 'Overig' is er voor de planning: daar staat het werk zonder
            // eigenaar. Hier hoort iedereen al bij Studio Yoko, een eigen
            // team, Freelancers of Inactief team, dus valt er niets over.
            return null
          }

          return (
            <>
              {volgordeFout && (
                <div role="alert" style={{ marginBottom: 12, padding: '8px 10px', borderRadius: 8,
                  background: 'var(--overlay-faint)', border: '1px solid var(--border)',
                  fontSize: 12, color: 'var(--text-secondary)' }}>
                  {volgordeFout}
                </div>
              )}
              {teamSections.map(section => sectie(section.id, section.name))}
              <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                Freelancers met werk in de afgelopen of komende {FREELANCER_ACTIVE_DAYS / 7} weken staan onder
                Freelancers, de rest onder Inactief team · met ↑ en ↓ zet je een sectie op z&apos;n plek,
                dezelfde volgorde als in Planning en To do&apos;s.
              </div>
            </>
          )
        })()}
        <p style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 12 }}>
          Klik op een foto of naam om het profiel te openen · klik op de uren/week om de capaciteit aan te passen (gedeeld met Planning) · eigen groepen maak je in Planning bij Mensen &amp; capaciteit en verschijnen hier automatisch.
        </p>
      </div>

      {/* AddMemberModal verwijderd — toevoegen / bewerken / verwijderen
          gaat nu via /team-admin (één bron van waarheid). */}

      {/* ── Contacts ── */}
      {groups.length > 0 && (
        <>
          <div style={{ fontSize: 12, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.07em', color: 'var(--text-muted)', marginBottom: 16 }}>
            Contacten · {groups.reduce((s, g) => s + g.contacts.length, 0)} personen
          </div>
          <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 10, overflow: 'visible' }}>
            {groups.map(group => (
              <ContactGroup key={group.id} group={group} onChange={updateGroup} />
            ))}
          </div>
        </>
      )}
    </div>
  )
}

// ─── Shared styles ─────────────────────────────────────────────────────────────
const cancelBtnStyle: React.CSSProperties = {
  padding: '6px 14px', borderRadius: 6, border: '1px solid var(--border)',
  background: 'var(--bg-hover)', color: 'var(--text-secondary)', cursor: 'pointer', fontSize: 12,
}
const saveBtnStyle: React.CSSProperties = {
  padding: '6px 14px', borderRadius: 6, border: 'none',
  background: 'var(--accent)', color: '#fff', cursor: 'pointer', fontSize: 12, fontWeight: 700,
}

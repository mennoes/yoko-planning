'use client'

import { supabase } from './supabase'
import { isOnDemoRoute, notifyDemoBlocked } from './demoFixtures'

async function authHeaders(): Promise<Record<string, string> | null> {
  // /demo heeft nooit een echte sessie — laat dat meteen zien met de
  // 'dit kan niet in deze versie'-toast i.p.v. een stille/onduidelijke
  // 'niet ingelogd'-fout verderop in elke aanroepende functie.
  if (isOnDemoRoute()) { notifyDemoBlocked(); return null }
  if (!supabase) return null
  const { data } = await supabase.auth.getSession()
  const token = data.session?.access_token
  if (!token) return null
  return { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
}

export async function startGoogleOAuth(boardId: string | null): Promise<void> {
  const headers = await authHeaders()
  if (!headers) { if (isOnDemoRoute()) return; throw new Error('niet ingelogd') }
  const res = await fetch('/api/google/auth', {
    method: 'POST', headers, body: JSON.stringify({ boardId }),
  })
  if (!res.ok) throw new Error('OAuth start mislukt')
  const { url } = await res.json() as { url: string }
  window.location.href = url
}

export type GoogleConnection = {
  calendarId:   string
  calendarName: string | null
  boardId:      string | null
  lastSyncAt:   string | null
}
export type GoogleCalAvailable = { id: string; summary: string; primary?: boolean; accessRole: string }

export async function fetchGoogleCalendars(): Promise<{ connections: GoogleConnection[]; available: GoogleCalAvailable[] }> {
  const headers = await authHeaders()
  if (!headers) return { connections: [], available: [] }
  const res = await fetch('/api/google/calendars', { headers })
  if (!res.ok) return { connections: [], available: [] }
  return res.json()
}

export async function updateGoogleCalendar(calendarId: string, patch: { newCalendarId?: string; boardId?: string | null }) {
  const headers = await authHeaders()
  if (!headers) return false
  const res = await fetch('/api/google/calendars', {
    method: 'POST', headers, body: JSON.stringify({ calendarId, ...patch }),
  })
  return res.ok
}

export async function disconnectGoogle(calendarId?: string) {
  const headers = await authHeaders()
  if (!headers) return false
  const res = await fetch('/api/google/disconnect', {
    method: 'POST', headers, body: JSON.stringify({ calendarId }),
  })
  return res.ok
}

export type SyncResult = {
  calendarId: string
  added:      number
  updated:    number
  removed:    number
  error?:     string
}

export async function importBoardsFromBundle(): Promise<{ ok: boolean; stats?: Record<string, { groups: number; items: number; subitems: number }>; error?: string } | null> {
  const headers = await authHeaders()
  if (!headers) return null
  const res = await fetch('/api/admin/import-boards', { method: 'POST', headers })
  return res.json().catch(() => ({ ok: false, error: 'Bad response' }))
}

export async function cleanupGoogleDuplicates(): Promise<{ deleted: number; keptForHours?: number; perBoard: Record<string, number> } | null> {
  const headers = await authHeaders()
  if (!headers) return null
  const res = await fetch('/api/google/cleanup', { method: 'POST', headers })
  if (!res.ok) return null
  return res.json()
}

export async function syncGoogleNow(automatic = false): Promise<SyncResult[]> {
  const headers = await authHeaders()
  if (!headers) return []
  if (automatic) headers['x-yoko-auto'] = '1'
  const res = await fetch('/api/google/sync', { method: 'POST', headers })
  if (!res.ok) return []
  const body = await res.json().catch(() => ({})) as { results?: SyncResult[] }
  return body.results ?? []
}

export type OmdenkenRouteResult = { ok: boolean; moved: number; names: string[]; error?: string }

export async function routeOmdenkenNow(): Promise<OmdenkenRouteResult> {
  const headers = await authHeaders()
  if (!headers) return { ok: false, moved: 0, names: [], error: 'niet_ingelogd' }
  const res = await fetch('/api/maintenance/route-omdenken', { method: 'POST', headers })
  const body = await res.json().catch(() => ({ ok: false, moved: 0, names: [], error: 'ongeldig_antwoord' })) as OmdenkenRouteResult
  if (!res.ok) return { ...body, ok: false }
  return body
}

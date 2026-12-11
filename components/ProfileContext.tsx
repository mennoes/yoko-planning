'use client'

import { createContext, useContext, useState, useEffect, ReactNode } from 'react'
import { usePathname } from 'next/navigation'
import type { UserProfile } from '@/lib/profile'
import { loadProfile, saveProfile } from '@/lib/profile'
import { supabase, hasSupabase, requiresAuth, type DbProfile } from '@/lib/supabase'
import { clearAuthCache } from '@/lib/sync'
import { isDemoPath, DEMO_PROFILE } from '@/lib/demoFixtures'
import { registerLoginDevice } from '@/lib/deviceAlerts'

type Ctx = {
  profile:    UserProfile | null
  setProfile: (p: UserProfile) => void
  needsSetup: boolean
  openEdit:   () => void
  editOpen:   boolean
  closeEdit:  () => void
  signOut:    () => void
  isAuthenticated: boolean
  authChecked: boolean
  authUnavailable: boolean
}

const ProfileCtx = createContext<Ctx>({
  profile: null, setProfile: () => {}, needsSetup: false,
  openEdit: () => {}, editOpen: false, closeEdit: () => {},
  signOut: () => {}, isAuthenticated: false, authChecked: false, authUnavailable: false,
})

function dbToProfile(db: DbProfile): UserProfile {
  return { memberId: db.member_id, name: db.name, color: db.color, photo: db.photo }
}

export function ProfileProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname()
  const demo = isDemoPath(pathname)
  // De publieke demo heeft altijd een profiel. Geef dat al tijdens de
  // eerste render mee, zodat mobiel niet eerst een lege/auth-shell hoeft te
  // hydrateren voordat Bert verschijnt.
  const [profile,         setProfileState] = useState<UserProfile | null>(() => demo ? DEMO_PROFILE : null)
  const [loaded,          setLoaded]       = useState(demo)
  const [authChecked,     setAuthChecked]  = useState(demo || !requiresAuth)
  const [authUnavailable, setAuthUnavailable] = useState(false)
  const [editOpen,        setEditOpen]     = useState(false)
  // When auth is not required (bypass on), we're auto-authenticated.
  // When auth IS required and we have a supabase client, we wait for session.
  const [isAuthenticated, setIsAuthenticated] = useState(!requiresAuth)

  // ── Publieke /demo-route: nooit Supabase of het echte localStorage-
  // profiel raken — vaste nep-identiteit uit een EIGEN, geïsoleerde
  // localStorage-key (zodat 'bewerk mijn profiel' de sessie overleeft
  // zonder ooit de echte 'yoko-profile'-key aan te raken), altijd
  // 'klaar', nooit auth nodig.
  useEffect(() => {
    if (!demo) return
    let initial = DEMO_PROFILE
    try {
      const raw = window.localStorage.getItem('yoko-demo-profile-fantasy-v1')
      if (raw) initial = JSON.parse(raw) as UserProfile
    } catch {}
    setProfileState(initial)
    setLoaded(true)
  }, [demo])

  // ── Without supabase client (no config): use localStorage ──────────────────
  useEffect(() => {
    if (demo) return
    if (supabase) return
    setProfileState(loadProfile())
    setLoaded(true)
  }, [demo])

  // ── With Supabase: keep auth state and load profile if signed in ───────────
  useEffect(() => {
    if (demo) return
    if (!supabase) return
    let active = true
    let profileRead = 0
    let authEventVersion = 0
    const timer = window.setTimeout(() => {
      if (active) setAuthUnavailable(true)
    }, 8_000)
    function finishAuth() {
      window.clearTimeout(timer)
      setAuthUnavailable(false)
      setAuthChecked(true)
    }
    // Always start by loading local profile so the UI has something
    const local = loadProfile(); if (local) setProfileState(local)

    async function loadFromSupabase(userId: string) {
      if (!active) return
      const read = ++profileRead
      try {
        const { data, error } = await supabase!.from('profiles').select('*').eq('user_id', userId).maybeSingle()
        if (!active || read !== profileRead || error) return
        if (data) {
          const p = dbToProfile(data as DbProfile)
          setProfileState(p)
          try { saveProfile(p) } catch { /* Optional offline copy, not a condition for loading the signed-in profile. */ }
        }
        setLoaded(true)
      } catch { /* A slow or unavailable profile must not block a verified session. */ }
    }

    const initialAuthVersion = authEventVersion
    supabase.auth.getSession().then(({ data: { session }, error }) => {
      if (!active || initialAuthVersion !== authEventVersion) return
      if (error) {
        window.clearTimeout(timer)
        setAuthUnavailable(true)
        return
      }
      if (session?.user) {
        // Cache in getCurrentUserId leeggooien — die had eerder mogelijk
        // een 'null' resultaat opgeslagen toen de sessie nog niet binnen
        // was, en zou anders alle daaropvolgende RLS-queries laten falen
        // alsof we niet ingelogd zijn.
        clearAuthCache()
        setIsAuthenticated(true)
        finishAuth()
        registerLoginDevice(session)
        loadFromSupabase(session.user.id)
      } else {
        // No session: only flip to "not authenticated" if auth is required.
        if (requiresAuth) setIsAuthenticated(false)
        finishAuth()
        setLoaded(true)
      }
    }).catch(() => {
      if (!active || initialAuthVersion !== authEventVersion) return
      window.clearTimeout(timer)
      setAuthUnavailable(true)
    })

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_IN' && session?.user) {
        authEventVersion++
        clearAuthCache()
        setIsAuthenticated(true)
        finishAuth()
        registerLoginDevice(session)
        // Geen Supabase-query starten binnen de auth-callback zelf. Auth-js
        // houdt hier nog een browserslot vast; vooral iOS/PWA kon daardoor
        // signInWithPassword eindeloos laten wachten. De volgende task draait
        // pas nadat de SIGNED_IN-callback en het slot volledig klaar zijn.
        window.setTimeout(() => { void loadFromSupabase(session.user.id) }, 0)
      }
      if (event === 'TOKEN_REFRESHED' && session?.user) {
        // Token refresh kan op een nieuw user-id wijzen (zeldzaam) en in
        // elk geval willen we de cache opnieuw vullen vanuit de verse
        // sessie.
        clearAuthCache()
      }
      if (event === 'SIGNED_OUT') {
        authEventVersion++
        profileRead++
        clearAuthCache()
        if (requiresAuth) setIsAuthenticated(false)
        finishAuth()
        setProfileState(null)
        setLoaded(true)
      }
    })

    return () => {
      active = false
      window.clearTimeout(timer)
      subscription.unsubscribe()
    }
  }, [demo])

  async function setProfile(p: UserProfile) {
    // Demo-bezoeker bewerkt/switcht z'n profiel — bewaard in een EIGEN
    // 'yoko-demo-profile'-key, NOOIT de echte 'yoko-profile'-key of
    // Supabase. Anders overschrijft een demo-sessie in dezelfde browser
    // straks het échte profiel van de gebruiker.
    if (demo) {
      setProfileState(p)
      try { window.localStorage.setItem('yoko-demo-profile-fantasy-v1', JSON.stringify(p)) } catch {}
      return
    }
    saveProfile(p)
    setProfileState(p)
    setEditOpen(false)

    if (hasSupabase && supabase) {
      const { data: { session } } = await supabase.auth.getSession()
      if (session?.user) {
        await supabase.from('profiles').upsert({
          user_id:         session.user.id,
          member_id:       p.memberId,
          name:            p.name,
          color:           p.color,
          photo:           p.photo,
          weekly_capacity: 40,
        }, { onConflict: 'user_id' })

        // Google-events die eerder met lege owner_ids zijn binnengekomen
        // (omdat profiel toen nog niet gemapt was) krijgen nu de juiste
        // member_id. Kick een sync af zodat upserts opnieuw langskomen.
        try {
          const { syncGoogleNow } = await import('@/lib/googleClient')
          syncGoogleNow().catch(() => {})
        } catch { /* sync optional */ }
      }
    }
  }

  async function signOut() {
    if (demo) return
    try { (await import('@/lib/dropboxStoriesClient')).disconnectDropbox() } catch { /* Signing out must also work if sessionStorage is blocked. */ }
    if (hasSupabase && supabase) {
      // Log alleen deze browser uit. De standaard Supabase-scope is
      // 'global' en trekt óók sessies op andere apparaten in. Dat is vooral
      // vervelend voor collega's die onderweg of vanuit een andere tijdzone
      // op laptop én telefoon werken: uitloggen op het ene apparaat gooide
      // het andere er later onverwacht uit.
      await supabase.auth.signOut({ scope: 'local' })
    } else {
      setProfileState(null)
      saveProfile(null as unknown as UserProfile)
    }
  }

  return (
    <ProfileCtx.Provider value={{
      profile,
      setProfile,
      needsSetup: demo ? false : loaded && (!profile || !profile.memberId),
      openEdit:   () => setEditOpen(true),
      editOpen,
      closeEdit:  () => setEditOpen(false),
      signOut,
      isAuthenticated: demo ? true : isAuthenticated,
      authChecked: demo ? true : authChecked,
      authUnavailable: !demo && authUnavailable,
    }}>
      {children}
    </ProfileCtx.Provider>
  )
}

export const useProfile = () => useContext(ProfileCtx)

'use client'

import { ReactNode, useEffect, useRef, useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import Image from 'next/image'
import { ProfileProvider, useProfile } from './ProfileContext'
import { TeamPhotosProvider } from './TeamPhotosContext'
import { TeamProvider } from './TeamContext'
import { MemberPopupProvider } from './MemberPopup'
import { UndoProvider } from './UndoContext'
import Sidebar from './Sidebar'
import DemoShell from './DemoShell'
import ProfileSetup from './ProfileSetup'
import { hasStaticAvatar } from './UserAvatar'
import SearchPalette from './SearchPalette'
import TimerIndicator from './TimerIndicator'
import ThemeApply from './ThemeApply'
import { FeedbackBubble } from './FeedbackBubble'
import { MobilePullRefresh } from './MobilePullRefresh'
import BoardSaveIndicator from './BoardSaveIndicator'
import { hasSupabase, requiresAuth } from '@/lib/supabase'
import { useIsMobile } from '@/lib/useIsMobile'
import { pullPagesFromRemote, subscribeRemotePages } from '@/lib/pagesStore'
import { pullBoardFromRemote, subscribeRemoteBoard, hasPendingUserBoardEdits, boardHasWritableSnapshot, BOARD_NAMES } from '@/lib/boardStore'
import { pullBoardsFromRemote, subscribeRemoteBoards } from '@/lib/boardsRegistry'
import { loadSections as loadNavSections } from '@/lib/navStore'
import teamData from '@/data/team.json'
import { ensureRewindItems } from '@/lib/rewindScheduler'
import { pullCategoryOverrides, subscribeRemoteCategories } from '@/lib/workloadCategory'
import { pullCapacities, subscribeRemoteCapacities } from '@/lib/capacitiesStore'
import { pullProfileDaysOff, subscribeRemoteProfileDaysOff } from '@/lib/profileDaysOff'
import { pullFeedback, subscribeRemoteFeedback } from '@/lib/feedbackStore'
import { pullCommentsAll, subscribeRemoteComments } from '@/lib/commentsStore'
// (BOARD_NAMES re-used by the auto-sync tick below)
import { onAuthChange, isSyncing } from '@/lib/sync'
import { syncGoogleNow } from '@/lib/googleClient'
import { applySubitemRules } from '@/lib/subitemRules'
import { applyAutoStatus, notifyOverdueItems, planningDay } from '@/lib/autoStatus'
import { pullExtrasFromRemote, subscribeRemoteExtras } from '@/lib/teamExtras'

function Inner({ children }: { children: ReactNode }) {
  const { needsSetup, editOpen, isAuthenticated, authChecked, authUnavailable, profile, openEdit } = useProfile()
  // Profile leeft in een ref zodat de sync-effecten (met empty deps) altijd
  // de laatste memberId zien zonder herstart van pulls/subscriptions.
  const profileRef = useRef(profile)
  useEffect(() => { profileRef.current = profile }, [profile])
  const pathname = usePathname()
  const isDemoRoute = pathname.startsWith('/demo')
  const router   = useRouter()
  const isMobile = useIsMobile()
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [avatarReminderOpen, setAvatarReminderOpen] = useState(false)
  const mainRef = useRef<HTMLElement>(null)
  const [unconfirmedPath, setUnconfirmedPath] = useState<string | null>(null)
  const retryRefresh = useRef<(() => void) | null>(null)

  // Interne Link-navigatie blijft in dit document. Waarschuw bij een
  // document-unload alleen voor een eigen, nog onbevestigde wijziging.
  useEffect(() => {
    if (isDemoRoute) return
    const warnForPendingBoardSave = (event: BeforeUnloadEvent) => {
      if (!hasPendingUserBoardEdits()) return
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warnForPendingBoardSave)
    return () => window.removeEventListener('beforeunload', warnForPendingBoardSave)
  }, [isDemoRoute])

  useEffect(() => {
    if (!authChecked || !isAuthenticated || !profile?.memberId || profile.photo) return
    if (pathname.startsWith('/demo') || pathname === '/login' || hasStaticAvatar(profile.memberId)) return
    const key = `yoko-avatar-reminder-v1:${profile.memberId}`
    try {
      if (window.localStorage.getItem(key)) return
    } catch {}
    const timer = window.setTimeout(() => setAvatarReminderOpen(true), 500)
    return () => window.clearTimeout(timer)
  }, [authChecked, isAuthenticated, pathname, profile])

  function dismissAvatarReminder(openProfile = false) {
    if (profile?.memberId) {
      try { window.localStorage.setItem(`yoko-avatar-reminder-v1:${profile.memberId}`, '1') } catch {}
    }
    setAvatarReminderOpen(false)
    if (openProfile) openEdit()
  }

  // Scroll-positie onthouden per pad. Onze <main> scrolt intern, dus
  // Next's eigen scroll-restore (die alleen documentScroll bewaakt) doet
  // hier niets. We saven elke scroll-positie in sessionStorage en spelen
  // hem terug bij elke pathname-change.
  useEffect(() => {
    const el = mainRef.current
    if (!el) return
    const key = `yoko-scroll:${pathname}`
    const target = parseInt(sessionStorage.getItem(key) ?? '0', 10) || 0

    // Restore in twee passes: meteen na het eerste frame, en nogmaals na
    // 300ms zodat ook pagina's die data van Supabase laden (en daardoor
    // hoger worden) alsnog op de juiste plek terechtkomen.
    let retryTimer: ReturnType<typeof setTimeout> | null = null
    if (target > 0) {
      requestAnimationFrame(() => { if (mainRef.current) mainRef.current.scrollTop = target })
      retryTimer = setTimeout(() => {
        if (mainRef.current && mainRef.current.scrollTop < target) {
          mainRef.current.scrollTop = target
        }
      }, 320)
    }

    let raf: number | null = null
    const onScroll = () => {
      if (raf) cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        sessionStorage.setItem(key, String(el.scrollTop))
      })
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      el.removeEventListener('scroll', onScroll)
      if (raf) cancelAnimationFrame(raf)
      if (retryTimer) clearTimeout(retryTimer)
      sessionStorage.setItem(key, String(el.scrollTop))
    }
  }, [pathname])

  useEffect(() => {
    // Wait for the initial session check before redirecting — otherwise a hard
    // refresh on a deep link bounces to /login and back.
    if (!authChecked) return
    if (requiresAuth && !isAuthenticated && pathname !== '/login' && !pathname.startsWith('/share') && !pathname.startsWith('/auth') && !pathname.startsWith('/demo')) {
      const next = pathname + (typeof window !== 'undefined' ? window.location.search : '')
      router.replace(`/login?next=${encodeURIComponent(next)}`)
    }
  }, [authChecked, isAuthenticated, pathname, router])

  useEffect(() => { setDrawerOpen(false); setSearchOpen(false) }, [pathname])

  // De actuele Yoko-agenda's ophalen staat los van Google-import en
  // realtime. Mobiele browsers kunnen een tab uit slaap herstellen zonder
  // opnieuw te mounten of gemiste realtime-events af te leveren.
  useEffect(() => {
    if (!hasSupabase || !isAuthenticated || isDemoRoute || pathname === '/login' || pathname.startsWith('/share') || pathname.startsWith('/auth')) return
    let active = true
    let pending = false
    async function refreshFromOnline(event?: Event) {
      if (pending || document.visibilityState === 'hidden') return
      pending = true
      try {
        let ok = await pullBoardsFromRemote()
        if (!active) return
        const agenda = pathname.startsWith('/projects/') ? pathname.split('/')[2] : null
        if (agenda && BOARD_NAMES.includes(agenda)) {
          ok = await pullBoardFromRemote(agenda, { force: !event || event.type === 'online' }) && ok
        } else if (pathname === '/' || pathname === '/todos') {
          // A resumed Home/To do's page can miss realtime for any agenda.
          const reads = await Promise.all([...BOARD_NAMES].map(name => pullBoardFromRemote(name)))
          ok = reads.every(Boolean) && ok
        }
        if (active && (agenda || ['/', '/todos', '/planning'].includes(pathname))) {
          ok = await pullCommentsAll() && ok
          if (active) setUnconfirmedPath(ok ? null : pathname)
        }
      } catch { if (active) setUnconfirmedPath(pathname) }
      finally { pending = false }
    }
    void refreshFromOnline()
    retryRefresh.current = refreshFromOnline
    window.addEventListener('focus', refreshFromOnline)
    window.addEventListener('online', refreshFromOnline)
    window.addEventListener('pageshow', refreshFromOnline)
    document.addEventListener('visibilitychange', refreshFromOnline)
    return () => {
      active = false
      retryRefresh.current = null
      window.removeEventListener('focus', refreshFromOnline)
      window.removeEventListener('online', refreshFromOnline)
      window.removeEventListener('pageshow', refreshFromOnline)
      document.removeEventListener('visibilitychange', refreshFromOnline)
    }
  }, [isAuthenticated, isDemoRoute, pathname])

  // Sync de browser-tab-title met de huidige route — makkelijker switchen
  // tussen meerdere Yoko-tabs in dezelfde browser. We mappen vaste routes
  // op een leesbaar label; voor dynamische routes (boards, pages, profielen)
  // proberen we de geregistreerde sidebar-label of een fallback uit het
  // pad-segment. Suffix '· Yoko' helpt om Yoko-tabs visueel te herkennen
  // tussen andere apps.
  useEffect(() => {
    if (typeof document === 'undefined') return
    function titleFor(path: string): string {
      if (!path || path === '/') return 'Home'
      const seg = path.split('/').filter(Boolean)
      const root = seg[0]
      if (root === 'planning')  return 'Planning'
      if (root === 'todos')     return "To do's"
      if (root === 'ideas')     return 'Ideeën'
      if (root === 'team')      return 'Team'
      if (root === 'kantoor')   return 'Kantoor'
      if (root === 'activity')  return 'Activiteit'
      if (root === 'accounts')  return 'Accounts'
      if (root === 'login')     return 'Inloggen'
      if (root === 'auth')      return 'Authenticatie'
      if (root === 'share')     return 'Gedeelde weergave'
      if (root === 'projects' && seg[1]) {
        try {
          const sections = loadNavSections()
          const item = sections.flatMap(s => s.items).find(i => i.href === `/projects/${seg[1]}`)
          if (item?.label) return item.label
        } catch {}
        return seg[1].charAt(0).toUpperCase() + seg[1].slice(1)
      }
      if (root === 'pages' && seg[1]) {
        try {
          const sections = loadNavSections()
          const item = sections.flatMap(s => s.items).find(i => i.href === `/pages/${seg[1]}`)
          if (item?.label) return item.label
        } catch {}
        return 'Pagina'
      }
      if (root === 'profile' && seg[1]) {
        const m = teamData.members.find(x => x.id === seg[1])
        if (m) return m.name
        return 'Profiel'
      }
      return root.charAt(0).toUpperCase() + root.slice(1)
    }
    document.title = `${titleFor(pathname)} · Yoko`
  }, [pathname])

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      // ⌘/Ctrl + K én ⌘/Ctrl + Space openen het zoekvenster — Space is
      // makkelijker met één hand.
      if ((e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K' || e.key === ' ' || e.code === 'Space')) {
        e.preventDefault(); setSearchOpen(o => !o)
      } else if (e.key === 'Escape' && searchOpen) {
        setSearchOpen(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [searchOpen])

  // Remote sync — pulls + subscribes when user is signed in.
  useEffect(() => {
    // De publieke demo is volledig lokaal. Ook wanneer de bezoeker toevallig
    // nog bij Yoko is ingelogd mag deze schil geen echte Supabase-data
    // pullen, wijzigen of snapshots voor de echte agenda's aanmaken.
    if (isDemoRoute) return
    const unsubs: Array<() => void> = []
    let generation = 0
    async function start() {
      const current = ++generation
      const syncing = await isSyncing()
      if (!syncing || current !== generation) return
      // Boards registry — eerst pullen zodat BOARD_NAMES gevuld is
      // voordat we per bord gaan pullen.
      const registryOk = await pullBoardsFromRemote()
      if (current !== generation) return
      unsubs.push(subscribeRemoteBoards())
      // Pages
      pullPagesFromRemote()
      unsubs.push(subscribeRemotePages())
      // Workload category overrides
      pullCategoryOverrides()
      unsubs.push(subscribeRemoteCategories())
      // Team capaciteiten (u/w per persoon)
      pullCapacities()
      unsubs.push(subscribeRemoteCapacities())
      // Vrije dagen per persoon (Ma=1..Zo=7)
      pullProfileDaysOff()
      unsubs.push(subscribeRemoteProfileDaysOff())
      // Runtime-toegevoegde teamleden (via /team UI). Trekt 't merge-werk
      // op localStorage-niveau zelf, deze pull haalt cross-device additions.
      pullExtrasFromRemote()
      unsubs.push(subscribeRemoteExtras())
      // Feedback / ideeën / bugs (floating bubble)
      pullFeedback()
      unsubs.push(subscribeRemoteFeedback())
      // Comments cross-browser sync
      pullCommentsAll()
      unsubs.push(subscribeRemoteComments())
      // Auto-plan Rewind-items voor huidige + volgende maand zodra de
      // boards zijn geladen. Idempotent (skipt bestaande).
      const confirmed: string[] = []
      // Boards: remote ophalen en daarna realtime volgen.
      for (const b of BOARD_NAMES) {
        // Een mislukte pull betekent niet dat de online agenda leeg is. De
        // oude fallback pushte dan blind de lokale cache omhoog en kon zo
        // wijzigingen van een ander apparaat terugzetten. Nieuwe agenda's
        // worden al expliciet aangemaakt; hier is remote altijd leidend.
        const ok = await pullBoardFromRemote(b)
        if (current !== generation) return
        if (ok && registryOk && boardHasWritableSnapshot(b)) confirmed.push(b)
        unsubs.push(subscribeRemoteBoard(b))
      }
      if (confirmed.includes('yoko')) ensureRewindItems(2)
      // Eén keer na de initiële pull: items waarvan de timeline zojuist
      // 'live' is geworden krijgen status 'Working on...'. Loopt ook zonder
      // Google-sync (de tweede useEffect-tick) zodat een nieuwe dag direct
      // het juiste status-beeld geeft.
      if (current !== generation) return
      try { await applyAutoStatus(confirmed) } catch {}
      try { await notifyOverdueItems(profileRef.current?.memberId, confirmed) } catch {}
    }
    start()
    const offAuth = onAuthChange(() => {
      while (unsubs.length) unsubs.pop()?.()
      start()
    })
    return () => { generation++; offAuth(); while (unsubs.length) unsubs.pop()?.() }
  }, [isDemoRoute])

  // Google Calendar sync — pull on mount + periodiek zolang de tab open is.
  useEffect(() => {
    // Zelfde harde grens als hierboven: /demo start geen Google-sync,
    // auto-status, notificaties of recovery-snapshots van echte borden.
    if (isDemoRoute) return
    let cancelled = false
    let lastSyncAt = 0
    let checkedDay = planningDay()
    const MIN_VISIBILITY_INTERVAL_MS = 15 * 60 * 1000
    async function tick(reason: 'mount' | 'interval' | 'visibility' = 'interval') {
      if (cancelled) return
      // Achtergrond-tabs slaan tick over: als niemand ernaar kijkt hoeven
      // we Vercel-bandwidth niet te verbranden.
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return
      // Tab-terug-in-focus draaien we alleen 'n verse sync wanneer 't
      // langer dan 5 min geleden was — snel tab-switchen mag geen sync-
      // spam veroorzaken.
      const day = planningDay()
      if (day === checkedDay && reason === 'visibility' && Date.now() - lastSyncAt < MIN_VISIBILITY_INTERVAL_MS) return
      const syncing = await isSyncing()
      if (cancelled || (!syncing && day === checkedDay)) return
      lastSyncAt = Date.now()
      if (syncing) await syncGoogleNow(true)
      // Defensive force-pull — realtime can drop events, this guarantees the
      // local cache reflects whatever the sync just wrote.
      if (cancelled || !await pullBoardsFromRemote()) return
      const ids = [...BOARD_NAMES]
      const successes = await Promise.all(ids.map(b => pullBoardFromRemote(b)))
      if (cancelled) return
      const confirmed = ids.filter((id, i) => successes[i] && boardHasWritableSnapshot(id))
      if (confirmed.length === ids.length) checkedDay = day
      // Past geleerde nesting-regels toe: nieuwe Google-events die lijken op
      // een eerder handmatig genest item belanden direct onder dezelfde parent.
      if (confirmed.length === ids.length) {
        try { await applySubitemRules(confirmed) } catch {}
      }
      // Items waarvan de timeline 'nu' is en die nog geen status hebben
      // krijgen automatisch 'Working on...'. Manuele statussen blijven staan.
      try { await applyAutoStatus(confirmed) } catch {}
      // Niet-Google items waarvan de eind-datum voorbij is sturen één keer
      // een 'klaar?'-notificatie aan de eigenaar (de huidige user). Google-
      // items handelen we via auto-Done in de server-sync af.
      try { await notifyOverdueItems(profileRef.current?.memberId, confirmed) } catch {}
      // Daily snapshot per bord — server-route is idempotent: maakt geen
      // tweede snapshot aan op dezelfde dag. Eerste user die de app vandaag
      // opent triggert effectief de cron. localStorage-flag voorkomt dat
      // tabs binnen dezelfde sessie 't N keer proberen.
      try {
        const todayKey = `yoko-snapshot-attempt:${new Date().toISOString().slice(0,10)}`
        if (typeof window !== 'undefined' && !window.localStorage.getItem(todayKey)) {
          window.localStorage.setItem(todayKey, '1')
          const { supabase: sb } = await import('@/lib/supabase')
          const sess = await sb?.auth.getSession()
          const token = sess?.data.session?.access_token
          if (token) {
            for (const board of BOARD_NAMES) {
              fetch('/api/snapshots/create', {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({ boardId: board }),
              }).catch(() => {})
            }
          }
        }
      } catch {}
    }
    tick('mount')
    // Iedere 15 minuten verversen zolang de planner zichtbaar is. Bij mount
    // en terugkeer na 15 minuten syncen we ook direct. Zo blijven externe
    // Google-wijzigingen actueel zonder elke open tab onnodig te laten pompen.
    const id = setInterval(() => tick('interval'), 15 * 60 * 1000)
    function onVisibility() {
      if (typeof document === 'undefined') return
      if (document.visibilityState === 'visible') tick('visibility')
    }
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility)
    const offAuth = onAuthChange(() => { tick('mount') })
    return () => {
      cancelled = true
      clearInterval(id)
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility)
      offAuth()
    }
  }, [isDemoRoute])

  // Login + share + auth routes: geen sidebar, geen ProfileSetup, geen auth-redirect
  if (pathname === '/login' || pathname.startsWith('/share') || pathname.startsWith('/auth')) {
    return (
      <>
        <ThemeApply />
        <main style={{ flex: 1, overflow: 'auto', background: 'var(--bg-base)', minWidth: 0 }}>{children}</main>
      </>
    )
  }

  // /demo: eigen lichte navigatie-schil i.p.v. de echte Sidebar (die
  // SearchPalette/NotificationBell/FeedbackBubble/TimerIndicator/comments
  // meesleept — allemaal aan een echt account gebonden). Geen
  // ProfileSetup, geen auth-redirect; ProfileProvider/TeamProvider geven
  // hier al een vaste nep-identiteit + nep-team (zie lib/demoFixtures.ts).
  if (pathname.startsWith('/demo')) {
    return (
      <>
        <ThemeApply />
        <DemoShell>{children}</DemoShell>
      </>
    )
  }

  // Toon alleen de beschermde UI nadat de sessie is bevestigd. Een trage
  // sessiecontrole blijft zichtbaar en herstelbaar in plaats van leeg.
  if (requiresAuth && (!authChecked || !isAuthenticated)) {
    return (
      <>
        <ThemeApply />
        <main style={{ flex: 1, display: 'grid', placeItems: 'center', padding: 24, background: 'var(--bg-base)', color: 'var(--text-primary)' }}>
          <div style={{ textAlign: 'center' }}>
            <p role="status">{authUnavailable ? 'Je sessie kon niet worden gecontroleerd.' : 'Yoko Planning laden…'}</p>
            {authUnavailable && <button type="button" onClick={() => window.location.reload()}
              style={{ border: 0, borderRadius: 8, padding: '9px 14px', background: 'var(--accent)', color: '#111', fontWeight: 700, cursor: 'pointer' }}>
              Opnieuw proberen
            </button>}
          </div>
        </main>
      </>
    )
  }

  return (
    <>
      <Sidebar isMobile={isMobile} open={!isMobile || drawerOpen} onClose={() => setDrawerOpen(false)}
        onOpenSearch={() => {
          setSearchOpen(true)
          if (isMobile) setDrawerOpen(false)
        }} />

      {isMobile && drawerOpen && (
        <div onClick={() => setDrawerOpen(false)}
          aria-hidden="true"
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.42)', backdropFilter: 'blur(2px)', zIndex: 9490 }} />
      )}

      {isMobile && !drawerOpen && (
        /* Het kleine Yoko-handje opent het menu in de mobiele header. Zoeken en
           meldingen staan in het uitklapmenu, zodat paginaknoppen ernaast
           op dezelfde compacte regel kunnen staan. */
        <div style={{ position: 'fixed', top: 10, left: 10, zIndex: 70, display: 'flex', alignItems: 'center' }}>
          <button onClick={() => setDrawerOpen(true)} aria-label="Menu openen"
            style={{
              width: 38, height: 38, borderRadius: 9,
              background: 'var(--bg-card)', border: '1px solid var(--border-light)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              cursor: 'pointer', boxShadow: '0 1px 3px rgba(0,0,0,0.06)',
              color: 'var(--text-primary)', padding: 0,
            }}>
            <Image src="/yoko-logo.png" alt="" width={26} height={26} unoptimized style={{ display: 'block' }} />
          </button>
        </div>
      )}

      <SearchPalette open={searchOpen} onClose={() => setSearchOpen(false)} />
      <TimerIndicator />
      <FeedbackBubble />
      <BoardSaveIndicator />

      {avatarReminderOpen && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 9900,
          background: 'rgba(0,0,0,0.38)', display: 'flex', alignItems: 'center', justifyContent: 'center',
          padding: 20, backdropFilter: 'blur(3px)' }}>
          <div role="dialog" aria-modal="true" aria-label="Voeg een profielfoto toe"
            style={{ width: 360, maxWidth: '100%', borderRadius: 16,
              border: '1px solid var(--border)', background: 'var(--bg-card)',
              boxShadow: '0 18px 50px rgba(0,0,0,0.3)', padding: 24, textAlign: 'center' }}>
            <div style={{ width: 58, height: 58, borderRadius: '50%', margin: '0 auto 14px',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              background: (profile?.color ?? '#9aadbd') + '25', color: profile?.color ?? '#9aadbd',
              fontSize: 20, fontWeight: 800 }}>
              {(profile?.name ?? profile?.memberId ?? '?').split(' ').map(w => w[0]).slice(0, 2).join('').toUpperCase()}
            </div>
            <h2 style={{ margin: '0 0 8px', fontSize: 20, color: 'var(--text-primary)' }}>Maak het wat persoonlijker</h2>
            <p style={{ margin: '0 0 20px', fontSize: 13.5, lineHeight: 1.5, color: 'var(--text-muted)' }}>
              Een profielfoto maakt de planning net wat leuker en helpt iedereen je sneller herkennen.
            </p>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.2fr', gap: 8 }}>
              <button onClick={() => dismissAvatarReminder(false)}
                style={{ padding: '10px 12px', borderRadius: 9, border: '1px solid var(--border)',
                  background: 'var(--bg-card)', color: 'var(--text-secondary)', cursor: 'pointer', fontWeight: 600 }}>
                Later
              </button>
              <button onClick={() => dismissAvatarReminder(true)}
                style={{ padding: '10px 12px', borderRadius: 9, border: 'none',
                  background: 'var(--accent)', color: '#111', cursor: 'pointer', fontWeight: 800 }}>
                Foto toevoegen
              </button>
            </div>
          </div>
        </div>
      )}

      <main ref={mainRef}
        style={{
        flex: 1, overflow: 'auto', background: 'var(--bg-base)', minWidth: 0,
        width: isMobile ? '100%' : undefined, position: 'relative',
        overscrollBehaviorY: isMobile ? 'contain' : undefined,
      }}>
        {isMobile ? <MobilePullRefresh key={pathname} /> : <BackButton pathname={pathname} />}
        {unconfirmedPath === pathname && (pathname === '/' || pathname === '/todos' || pathname.startsWith('/projects/')) && (
          <div role="status" style={{ padding: isMobile ? '12px 16px 12px 62px' : '8px 16px', background: 'var(--bg-card)', color: 'var(--text-primary)', fontSize: 14 }}>
            Nog niet alles is online gecontroleerd. Je ziet mogelijk een oudere versie.{' '}
            <button type="button" onClick={() => retryRefresh.current?.()}>Opnieuw ophalen</button>
          </div>
        )}
        {children}
      </main>
      {(needsSetup || editOpen) && <ProfileSetup />}
    </>
  )
}

// Top-level routes have their own sidebar entry — no back button needed.
const TOP_LEVEL_ROUTES = new Set(['/', '/planning', '/todos', '/ideas', '/team', '/accounts', '/activity', '/kantoor'])

function BackButton({ pathname }: { pathname: string }) {
  const router = useRouter()
  const isDeep =
    !TOP_LEVEL_ROUTES.has(pathname) &&
    !pathname.startsWith('/projects') &&  // projects appear in sidebar
    pathname !== '/'
  if (!isDeep) return null
  return (
    <button onClick={() => router.back()} title="Terug"
      style={{
        position: 'absolute', top: 14, left: 14, zIndex: 30,
        width: 36, height: 36, borderRadius: 9,
        background: 'var(--bg-card)', border: '1px solid var(--border-light)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        cursor: 'pointer', boxShadow: '0 1px 3px rgba(0,0,0,0.06)',
        color: 'var(--text-primary)', padding: 0,
      }}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <line x1="19" y1="12" x2="5" y2="12" />
        <polyline points="12 19 5 12 12 5" />
      </svg>
    </button>
  )
}

export default function AppShell({ children }: { children: ReactNode }) {
  return (
    <UndoProvider>
      <ProfileProvider>
        <TeamProvider>
          <TeamPhotosProvider>
            <MemberPopupProvider>
              <Inner>{children}</Inner>
            </MemberPopupProvider>
          </TeamPhotosProvider>
        </TeamProvider>
      </ProfileProvider>
    </UndoProvider>
  )
}

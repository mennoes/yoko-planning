import { createClient, type LockFunc } from '@supabase/supabase-js'
import { browserAuthStorage } from './authStorage'

const url    = process.env.NEXT_PUBLIC_SUPABASE_URL  ?? ''
const key    = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? ''
// Auth is required unless explicitly disabled with NEXT_PUBLIC_BYPASS_AUTH=true.
const bypass = process.env.NEXT_PUBLIC_BYPASS_AUTH === 'true'

// Supabase client is available whenever URL+key are set, regardless of auth
// bypass. Auth-redirect / login-required behavior is gated separately by
// `requiresAuth`. Keeping the client always available lets sync code make
// authenticated queries when a user happens to be signed in even with bypass
// turned on.
const hasConfig = !!(url && key)

// Auth-js gebruikt normaal de Web Locks API om meerdere tabbladen rond één
// sessie te synchroniseren. Op mobiele Safari/Chrome en geïnstalleerde PWA's
// kan zo'n lock na backgrounden als zombie blijven hangen; daarna wacht elke
// login oneindig zonder request of foutmelding. Mobiel heeft meer aan een
// werkende sessie dan aan cross-tab serialisatie, dus daar voeren we de auth-
// handeling direct uit. Desktop behoudt de standaard veilige tab-lock.
const skipMobileAuthLock = typeof window !== 'undefined' && (
  /Android|iPhone|iPad|iPod/i.test(window.navigator.userAgent)
  || window.matchMedia?.('(display-mode: standalone)').matches
)
const directAuthLock: LockFunc = async (_name, _acquireTimeout, fn) => fn()

export const supabase = hasConfig
  ? createClient(url, key, { auth: {
      flowType: 'implicit',
      persistSession: true,
      autoRefreshToken: true,
      ...(typeof window !== 'undefined' ? { storage: browserAuthStorage() } : {}),
      ...(skipMobileAuthLock ? { lock: directAuthLock } : {}),
    } })
  : null

export const hasSupabase  = hasConfig                    // legacy export — keep
export const requiresAuth = !bypass && hasConfig

export type DbProfile = {
  id:              string
  user_id:         string
  member_id:       string
  name:            string
  color:           string
  photo:           string | null
  weekly_capacity: number
}

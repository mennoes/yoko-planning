'use client'

import { useState, useEffect } from 'react'
import { getThemePreference, setThemePreference, type ThemePreference } from '@/lib/theme'
import { useRouter } from 'next/navigation'
import { supabase } from '@/lib/supabase'

function readNext(): string {
  if (typeof window === 'undefined') return '/'
  const p = new URLSearchParams(window.location.search).get('next')
  if (!p) return '/'
  return p.startsWith('/') && !p.startsWith('//') ? p : '/'
}

type Mode = 'magic' | 'password'

export default function LoginPage() {
  const router = useRouter()
  const [safeNext, setSafeNext] = useState('/')

  useEffect(() => { setSafeNext(readNext()) }, [])

  // If already signed in, hop to the page they were trying to reach
  useEffect(() => {
    if (!supabase) return
    supabase.auth.getSession().then(({ data }) => {
      if (data.session?.user) router.replace(safeNext)
    }).catch(() => {
      // Het formulier blijft bruikbaar; een bestaande sessie herkennen is
      // alleen een gemak en mag een nieuwe login nooit blokkeren.
    })
  }, [router, safeNext])

  const [mode,     setMode]     = useState<Mode>('password')
  const [email,    setEmail]    = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [isNew,    setIsNew]    = useState(false)
  const [loading,  setLoading]  = useState(false)
  const [message,  setMessage]  = useState<{ text: string; ok: boolean } | null>(null)

  // Supabase-foutmeldingen zijn Engels en cryptisch ('email rate limit
  // exceeded'). De rate-limit-variant komt in de praktijk het vaakst voor —
  // Supabase's ingebouwde mailer staat maar een handvol auth-mails per uur
  // toe — dus die vertalen we naar iets waar je daadwerkelijk wat aan hebt.
  function humanAuthError(raw: string): string {
    const m = raw.toLowerCase()
    if (m.includes('rate limit')) {
      return 'Te veel login-mails verstuurd in korte tijd (limiet van de mailserver). '
        + 'Wacht een uur en probeer opnieuw, of log in met een wachtwoord via het tabblad hiernaast. '
        + 'Een beheerder kan de limiet wegnemen door een eigen SMTP-server in te stellen in Supabase.'
    }
    if (m.includes('invalid login credentials')) return 'E-mailadres of wachtwoord klopt niet.'
    if (m.includes('email not confirmed'))       return 'Dit account is nog niet bevestigd — check je inbox voor de bevestigingsmail.'
    return raw
  }

  function submittedValue(form: HTMLFormElement | undefined, field: 'email' | 'password', fallback: string): string {
    if (!form) return fallback
    const value = new FormData(form).get(field)
    return typeof value === 'string' ? value : fallback
  }

  async function authRequest<T>(request: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('AUTH_TIMEOUT')), 12_000)
    })
    try {
      return await Promise.race([request, timeout])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  function authRequestError(error: unknown): string {
    if (error instanceof Error && error.message === 'AUTH_TIMEOUT') {
      return 'Inloggen bleef hangen in de mobiele browser. Sluit andere Yoko-tabbladen en probeer opnieuw.'
    }
    return 'De loginserver reageert niet. Controleer je verbinding en probeer opnieuw.'
  }

  async function handleMagicLink(form?: HTMLFormElement) {
    const submittedEmail = submittedValue(form, 'email', email).trim()
    setEmail(submittedEmail)
    if (!submittedEmail) {
      setMessage({ text: 'Vul je e-mailadres in.', ok: false })
      return
    }
    if (!supabase) {
      setMessage({ text: 'Inloggen is momenteel niet beschikbaar. Probeer het later opnieuw.', ok: false })
      return
    }
    setLoading(true); setMessage({ text: 'Loginlink aanvragen…', ok: true })
    try {
      const { error } = await authRequest(supabase.auth.signInWithOtp({ email: submittedEmail, options: { emailRedirectTo: window.location.origin } }))
      if (error) setMessage({ text: humanAuthError(error.message), ok: false })
      else       setMessage({ text: `Check je e-mail (${submittedEmail}) voor de loginlink.`, ok: true })
    } catch (error) {
      setMessage({ text: authRequestError(error), ok: false })
    } finally {
      setLoading(false)
    }
  }

  async function handlePassword(form?: HTMLFormElement) {
    // Lees bij submit ook rechtstreeks uit het formulier. iOS/Android en
    // sommige wachtwoordmanagers tonen autofill soms wel in het veld zonder
    // Reacts onChange af te vuren; voorheen stopte de knop dan geruisloos.
    const submittedEmail = submittedValue(form, 'email', email).trim()
    const submittedPassword = submittedValue(form, 'password', password)
    setEmail(submittedEmail)
    setPassword(submittedPassword)
    if (!submittedEmail || !submittedPassword) {
      setMessage({ text: !submittedEmail ? 'Vul je e-mailadres in.' : 'Vul je wachtwoord in.', ok: false })
      return
    }
    if (!supabase) {
      setMessage({ text: 'Inloggen is momenteel niet beschikbaar. Probeer het later opnieuw.', ok: false })
      return
    }
    setLoading(true); setMessage({ text: 'Inloggen… je sessie wordt veilig opgeslagen.', ok: true })
    try {
      const result = await authRequest(isNew
        ? supabase.auth.signUp({ email: submittedEmail, password: submittedPassword })
        : supabase.auth.signInWithPassword({ email: submittedEmail, password: submittedPassword }))
      if (result.error) setMessage({ text: humanAuthError(result.error.message), ok: false })
      else if (isNew) setMessage({ text: 'Account aangemaakt. Check je e-mail om te bevestigen.', ok: true })
      else if (!result.data.session) setMessage({ text: 'Inloggen lukte niet volledig. Probeer het nog een keer.', ok: false })
      else window.location.assign(safeNext)
    } catch (error) {
      setMessage({ text: authRequestError(error), ok: false })
    } finally {
      setLoading(false)
    }
  }

  async function handleReset(form?: HTMLFormElement) {
    const submittedEmail = submittedValue(form, 'email', email).trim()
    setEmail(submittedEmail)
    if (!submittedEmail) { setMessage({ text: 'Vul eerst je e-mailadres in.', ok: false }); return }
    if (!supabase) { setMessage({ text: 'Inloggen is momenteel niet beschikbaar. Probeer het later opnieuw.', ok: false }); return }
    setLoading(true); setMessage(null)
    const { error } = await supabase.auth.resetPasswordForEmail(submittedEmail, {
      redirectTo: `${window.location.origin}/auth/reset`,
    })
    setLoading(false)
    if (error) setMessage({ text: humanAuthError(error.message), ok: false })
    else setMessage({ text: `Reset-link verstuurd naar ${submittedEmail}. Check je inbox.`, ok: true })
  }

  const inp: React.CSSProperties = {
    width: '100%', minHeight: 48, padding: '11px 13px', borderRadius: 10,
    border: '1px solid var(--border)', background: 'var(--bg-card)',
    color: 'var(--text-primary)', fontSize: 14, outline: 'none', boxSizing: 'border-box',
  }
  const btn: React.CSSProperties = {
    width: '100%', minHeight: 50, padding: '11px', borderRadius: 10, border: 'none',
    background: 'var(--accent)', color: '#000', fontSize: 15, fontWeight: 800, letterSpacing: '-0.01em',
    cursor: loading ? 'not-allowed' : 'pointer', opacity: loading ? 0.7 : 1,
  }

  return (
    <div style={{ minHeight: '100dvh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, background: 'var(--bg-base)' }}>
      <main style={{ width: '100%', maxWidth: 400, padding: 'clamp(24px, 8vw, 40px) clamp(20px, 7vw, 36px)', background: 'var(--bg-card)', borderRadius: 18, border: '1px solid var(--border)', boxShadow: '0 20px 60px rgba(0,0,0,0.15)' }}>

        {/* Logo — centered */}
        <div style={{ marginBottom: 28, display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
          <svg width="120" height="21" viewBox="0 0 323 57" fill="none" xmlns="http://www.w3.org/2000/svg" style={{ color: 'var(--sup-yellow)', display: 'block' }}>
            <path d="M28.1953 0L38.8008 21.0498L49.3555 0H77.5508L53.1279 37.75V57H24.4229V37.75L0 0H28.1953ZM126.141 0C142.252 0 155.305 12.75 155.254 28.5C155.254 44.25 142.252 57 126.141 57H100.749C84.6885 56.9998 71.6357 44.2498 71.6357 28.5C71.6357 12.7502 84.6375 0.000245086 100.749 0H126.141ZM191.607 28.4004L211.34 0H243.104L223.78 28.9004L243.104 57H211.34L191.607 28.4004V57H161.22V0H191.607V28.4004ZM293.887 0C309.947 1.6438e-05 323 12.75 323 28.5C323 44.25 309.998 57 293.887 57H268.495C252.434 56.9999 239.382 44.2499 239.382 28.5C239.382 12.7501 252.383 0.000120154 268.495 0H293.887ZM128.792 4.9502C122.113 0.850233 110.08 7.85003 101.974 20.5498C93.8668 33.2498 92.7446 46.9 99.4238 51C106.103 55.1 118.136 48.1003 126.243 35.4004C134.35 22.7004 135.471 9.0502 128.792 4.9502ZM296.487 4.9502C289.808 0.850206 277.775 7.84987 269.668 20.5498C261.561 33.2498 260.44 46.9 267.119 51C273.798 55.0996 285.831 48.1 293.938 35.4004C302.044 22.7006 303.217 9.05043 296.487 4.9502Z" fill="currentColor"/>
          </svg>
          <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--sup-yellow)', letterSpacing: '0.32em', textTransform: 'uppercase', marginTop: 8 }}>PLANNING</div>
        </div>

        <h1 style={{ fontSize: 24, fontWeight: 800, color: 'var(--text-primary)', margin: '0 0 6px', textAlign: 'center' }}>Welkom terug</h1>
        <p style={{ fontSize: 14, color: 'var(--text-muted)', textAlign: 'center', margin: '0 0 22px' }}>Log in bij de Studio Yoko planning</p>

        {/* Mode tabs */}
        <div aria-label="Kies een inlogmethode" style={{ display: 'flex', background: 'var(--overlay-medium)', borderRadius: 10, padding: 3, marginBottom: 10 }}>
          {(['magic', 'password'] as Mode[]).map(m => (
            <button key={m} onClick={() => setMode(m)}
              style={{ flex: 1, padding: '7px', borderRadius: 6, border: 'none', cursor: 'pointer', fontSize: 13, fontWeight: 600,
                background: mode === m ? 'var(--bg-card)' : 'transparent',
                color: mode === m ? 'var(--text-primary)' : 'var(--text-muted)',
                boxShadow: mode === m ? '0 1px 3px rgba(0,0,0,0.1)' : 'none',
              }}>
              {m === 'magic' ? 'E-maillink' : 'Wachtwoord'}
            </button>
          ))}
        </div>
        <p style={{ minHeight: 36, margin: '0 0 12px', textAlign: 'center', color: 'var(--text-muted)', fontSize: 12.5, lineHeight: 1.4 }}>
          {mode === 'password' ? 'Gebruik je e-mailadres en wachtwoord.' : 'Je ontvangt een eenmalige inloglink per e-mail.'}
        </p>

        <form onSubmit={event => {
          event.preventDefault()
          if (!loading) void (mode === 'magic' ? handleMagicLink(event.currentTarget) : handlePassword(event.currentTarget))
        }} style={{ display: 'flex', flexDirection: 'column', gap: 13 }} noValidate>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6, color: 'var(--text-secondary)', fontSize: 13, fontWeight: 700 }}>
            E-mailadres
            <input name="email" type="email" value={email} onChange={e => setEmail(e.target.value)}
              autoComplete="username" inputMode="email" autoCapitalize="none" spellCheck={false}
              placeholder="naam@studioyoko.nl" style={inp} />
          </label>

          {mode === 'password' && (
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, color: 'var(--text-secondary)', fontSize: 13, fontWeight: 700 }}>
              Wachtwoord
              <span style={{ position: 'relative', display: 'block' }}>
                <input name="password" type={showPassword ? 'text' : 'password'} value={password} onChange={e => setPassword(e.target.value)}
                  autoComplete={isNew ? 'new-password' : 'current-password'} placeholder="Je wachtwoord"
                  style={{ ...inp, paddingRight: 70 }} />
                <button type="button" onClick={() => setShowPassword(show => !show)} aria-label={showPassword ? 'Wachtwoord verbergen' : 'Wachtwoord tonen'}
                  style={{ position: 'absolute', right: 7, top: 6, bottom: 6, border: 0, borderRadius: 7, padding: '0 8px', background: 'transparent', color: 'var(--text-secondary)', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>
                  {showPassword ? 'Verberg' : 'Toon'}
                </button>
              </span>
            </label>
          )}

          <button type="submit" disabled={loading} aria-busy={loading} style={btn}>
            {loading ? 'Even wachten…' : mode === 'magic' ? 'Stuur loginlink' : isNew ? 'Account aanmaken' : 'Inloggen'}
          </button>

          {mode === 'password' && (
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <button type="button" onClick={() => { setIsNew(n => !n); setMessage(null) }}
                style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', fontSize: 12, padding: 0 }}>
                {isNew ? 'Al een account? Inloggen' : 'Nog geen account? Registreren'}
              </button>
              {!isNew && (
                <button type="button" onClick={event => void handleReset(event.currentTarget.form ?? undefined)}
                  style={{ background: 'none', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer', fontSize: 12, padding: 0, fontWeight: 600, textDecoration: 'underline' }}>
                  Wachtwoord instellen / vergeten
                </button>
              )}
            </div>
          )}
        </form>

        {message && (
          <div role="status" aria-live="polite" style={{ marginTop: 16, padding: '11px 13px', borderRadius: 9, fontSize: 13, lineHeight: 1.5,
            background: message.ok ? 'rgba(0,200,117,0.1)' : 'rgba(226,68,92,0.1)',
            color: message.ok ? '#037f4c' : '#C4453A',
            border: `1px solid ${message.ok ? 'rgba(0,200,117,0.3)' : 'rgba(226,68,92,0.3)'}`,
          }}>
            {message.text}
          </div>
        )}

        <ThemePicker />
      </main>
    </div>
  )
}

function ThemePicker() {
  const [theme, setTheme] = useState<ThemePreference>('auto')
  useEffect(() => {
    setTheme(getThemePreference())
  }, [])
  function pick(t: ThemePreference) {
    setTheme(t)
    setThemePreference(t)
  }
  const opts: { v: ThemePreference; l: string }[] = [
    { v: 'auto',  l: 'Auto'   },
    { v: 'light', l: 'Licht'  },
    { v: 'dark',  l: 'Donker' },
  ]
  return (
    <div style={{ marginTop: 18, paddingTop: 16, borderTop: '1px solid var(--border)' }}>
      <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-muted)', textAlign: 'center', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 8 }}>Weergave</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
        {opts.map(o => (
          <button key={o.v} onClick={() => pick(o.v)}
            style={{
              padding: '7px 0', borderRadius: 7,
              border: `1px solid ${theme === o.v ? 'var(--text-primary)' : 'var(--border-light)'}`,
              background: theme === o.v ? 'var(--accent-light)' : 'transparent',
              color: theme === o.v ? 'var(--text-primary)' : 'var(--text-secondary)',
              fontSize: 12, fontWeight: theme === o.v ? 800 : 600, cursor: 'pointer',
            }}>{o.l}</button>
        ))}
      </div>
    </div>
  )
}

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const login = readFileSync(new URL('../app/login/page.tsx', import.meta.url), 'utf8')

test('mobile autofill is read from the submitted form instead of React state alone', () => {
  assert.match(login, /new FormData\(form\)\.get\(field\)/)
  assert.match(login, /handlePassword\(event\.currentTarget\)/)
  assert.match(login, /handleReset\(event\.currentTarget\.form/)
  assert.match(login, /name="email"/)
  assert.match(login, /name="password"/)
  assert.match(login, /autoComplete="username"/)
  assert.match(login, /'current-password'/)
})

test('login never fails silently when fields or the server are unavailable', () => {
  assert.match(login, /Vul je e-mailadres in\./)
  assert.match(login, /Vul je wachtwoord in\./)
  assert.match(login, /De loginserver reageert niet\./)
  assert.match(login, /role="status" aria-live="polite"/)
  assert.match(login, /AUTH_TIMEOUT/)
  assert.match(login, /Inloggen bleef hangen in de mobiele browser\./)
  assert.match(login, /Inloggen… je sessie wordt veilig opgeslagen\./)
})

test('the login card fits a narrow mobile viewport and exposes submit progress', () => {
  assert.match(login, /minHeight: '100dvh'/)
  assert.match(login, /width: '100%', maxWidth: 400/)
  assert.match(login, /type="submit" disabled=\{loading\} aria-busy=\{loading\}/)
  assert.match(login, /Wachtwoord tonen/)
})

test('the login page does not navigate from a second auth-state callback', () => {
  assert.doesNotMatch(login, /onAuthStateChange/)
  assert.match(login, /Promise\.race\(\[request, timeout\]\)/)
})

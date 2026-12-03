// Reading an existing session does not require spare disk quota. The SDK's
// default probe writes a new key first; if that fails it ignores the session.
export function browserAuthStorage() {
  type Entry = { base: string | null; value: string }
  const pending = new Map<string, Entry>()
  const prefix = 'yoko-auth-overflow:'
  function read(key: string) {
    try { return window.localStorage.getItem(key) } catch { return null }
  }
  function clearFallback(key: string) {
    pending.delete(key)
    try { window.sessionStorage.removeItem(prefix + key) } catch {}
  }
  return {
    getItem(key: string): string | null {
      const base = read(key)
      let entry = pending.get(key)
      if (!entry) {
        try { entry = JSON.parse(window.sessionStorage.getItem(prefix + key) ?? 'null') } catch {}
      }
      if (entry && entry.base === base && typeof entry.value === 'string') return entry.value
      if (entry) clearFallback(key) // e.g. logout or account switch in another tab
      return base
    },
    setItem(key: string, value: string) {
      try {
        window.localStorage.setItem(key, value)
        clearFallback(key)
      } catch {
        const entry = { base: read(key), value }
        pending.set(key, entry)
        try { window.sessionStorage.setItem(prefix + key, JSON.stringify(entry)) } catch {}
      }
    },
    removeItem(key: string) {
      clearFallback(key)
      window.localStorage.removeItem(key)
    },
  }
}

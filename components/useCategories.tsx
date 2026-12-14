'use client'

import { useEffect, useState, type ReactNode } from 'react'
import { useProfile } from './ProfileContext'
import css from './categories.module.css'

// Keep presentation preferences out of shared project data. Only read on
// the client, and keep the controls usable even when storage is disabled.
export function useCategories(scope: string) {
  const { profile } = useProfile()
  const key = 'yoko-folds:' + JSON.stringify([profile?.memberId, scope])
  const [state, setState] = useState<{key:string; values:Record<string,boolean>}>({key:'', values:{}})
  useEffect(() => {
    let values: Record<string,boolean> = {}
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? '{}')
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) values = saved
    } catch {}
    setState({key, values})
  }, [key])
  const closed = (id: string, fallback=false) =>
    state.key === key && typeof state.values[id] === 'boolean' ? state.values[id] : fallback
  function setClosed(id: string, value: boolean) {
    setMany([id], value)
  }
  function setMany(ids: string[], value: boolean) {
    const values = state.key === key ? {...state.values} : {}
    for (const id of ids) values[id] = value
    setState({key, values})
    try { localStorage.setItem(key, JSON.stringify(values)) } catch {}
  }
  function button(id: string, label: string, children?: ReactNode, fallback=false) {
    const folded = closed(id, fallback)
    const title = label + (folded ? ' uitklappen' : ' inklappen')
    return <button type="button" className={css.toggle} aria-expanded={!folded}
      aria-label={title} title={title} onClick={() => setClosed(id, !folded)}>
      <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M3 6l5 5 5-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
      </svg>{children}
    </button>
  }
  return {closed, setClosed, setMany, button, header: (id:string) => closed(id) ? css.closed : ''}
}

'use client'
import { useCategories } from '@/components/useCategories'
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { getBoards, onBoardsRegistryUpdate } from '@/lib/boardsRegistry'
import { loadGroups } from '@/lib/boardStore'
import { loadCategoryOverrides, onCategoryOverridesChange } from '@/lib/workloadCategory'
import { teamProjectLists, type TeamProjectLists } from '@/lib/todoTeamProjects'
import styles from './TodoTeamProjects.module.css'

const calendarDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Amsterdam' })
const shortDate = new Intl.DateTimeFormat('nl-NL', { day: 'numeric', month: 'short', timeZone: 'UTC' })

export function TodoTeamProjects() {
  const folds = useCategories('todo-projects')
  const [lists, setLists] = useState<TeamProjectLists | null>(null)
  useEffect(() => {
    let today = ''
    const refresh = () => {
      today = calendarDay.format(new Date())
      setLists(teamProjectLists(getBoards().map(b => ({ id: b.id, name: b.name, groups: loadGroups(b.id, []) })), today, loadCategoryOverrides()))
    }
    refresh()
    const offBoards = onBoardsRegistryUpdate(refresh)
    const offCategories = onCategoryOverridesChange(refresh)
    window.addEventListener('yoko-board-update', refresh)
    const timer = window.setInterval(() => { if (today !== calendarDay.format(new Date())) refresh() }, 60_000)
    return () => { offBoards(); offCategories(); window.removeEventListener('yoko-board-update', refresh); window.clearInterval(timer) }
  }, [])
  return <section className={styles.overview} aria-label="Projecten van het team">
    {(['current','next'] as const).map(key => {
      const current = key === 'current'
      const rows = lists?.[key]
      return <section key={key} className={styles.group}>
        <h2 className={folds.header(key)}>{folds.button(key,current ? 'Lopende projecten' : 'Start volgende week',current ? 'Lopende projecten' : 'Start volgende week')} {rows && <small>{rows.length}</small>}</h2>
        {rows?.length ? <ul>{rows.map(row => <li key={JSON.stringify([row.board,row.id])}>
          <Link prefetch={false} href={'/projects/' + encodeURIComponent(row.board) + '?focus=' + encodeURIComponent(row.id)}>
            <span>{row.name}</span><small>{row.agenda}{!current && row.start && ' · ' + shortDate.format(new Date(row.start + 'T12:00:00Z'))}</small>
          </Link>
        </li>)}</ul> : <p>{!rows ? 'Projecten laden…' : current ? 'Geen lopende projecten.' : 'Volgende week starten er geen nieuwe projecten.'}</p>}
      </section>
    })}
  </section>
}

'use client'
import { useCategories } from '@/components/useCategories'
import dynamic from 'next/dynamic'
import { useEffect, useState, type ReactNode, type CSSProperties } from 'react'
import { UserAvatar } from './UserAvatar'
import { useTeam } from './TeamContext'
import { getBoards, onBoardsRegistryUpdate } from '@/lib/boardsRegistry'
import { loadGroups } from '@/lib/boardStore'
import { loadCategoryOverrides, onCategoryOverridesChange } from '@/lib/workloadCategory'
import { teamProjectLists, type TeamProjectLists } from '@/lib/todoTeamProjects'
import styles from './TodoTeamProjects.module.css'

const calendarDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Amsterdam' })
const shortDate = new Intl.DateTimeFormat('nl-NL', { day: 'numeric', month: 'short', timeZone: 'UTC' })

const LinkedItemDetailDrawer = dynamic(() => import('./BoardTable').then(m => m.LinkedItemDetailDrawer), { ssr: false })

export function TodoTeamProjects({ children }: { children?: ReactNode }) {
  const { allMembers } = useTeam()
  const [detail, setDetail] = useState<{ boardId: string; parentItemId: string } | null>(null)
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
  return <>
  <section className={styles.overview} aria-label="Projecten van het team">
    {(['current','next'] as const).map(key => {
      const current = key === 'current'
      const rows = lists?.[key]
      return <section key={key} className={styles.group} data-phase={key}>
        <h2 className={folds.header(key)}>{folds.button(key,current ? 'Lopende projecten' : 'Start volgende week',current ? 'Lopende projecten' : 'Start volgende week')} {rows && <small>{rows.length}</small>}</h2>
        {rows?.length ? <ul>{rows.map(row => <li key={JSON.stringify([row.board,row.id])}>
          <button type="button" className={styles.project} style={{ '--project': row.color || 'var(--accent)' } as CSSProperties}
            aria-haspopup="dialog" onClick={() => setDetail({boardId: row.board, parentItemId: row.id})}>
            <span className={styles.title}>{row.name}</span>
            <small>{row.agenda}{!current && row.start && ' · ' + shortDate.format(new Date(row.start + 'T12:00:00Z'))}</small>
            <span className={styles.crew}>
              {row.owners.length ? row.owners.map(id => {
                const name = allMembers.find(m => m.id === id)?.name ?? id
                return <span key={id} title={name}><UserAvatar memberId={id} size={22} />{name.split(' ')[0]}</span>
              }) : 'Nog niemand ingepland'}
            </span>
          </button>
        </li>)}</ul> : <p>{!rows ? 'Projecten laden…' : current ? 'Geen lopende projecten.' : 'Volgende week starten er geen nieuwe projecten.'}</p>}
      </section>
    })}
    {children}
  </section>
  {detail && <LinkedItemDetailDrawer {...detail} onClose={() => setDetail(null)} />}
  </>
}

'use client'
import type { useCategories } from '@/components/useCategories'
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

function weekLabel([from, to]: [string, string]) {
  const crossesYear = from.slice(0, 4) !== to.slice(0, 4)
  return 'ma ' + shortDate.format(new Date(from)) + (crossesYear ? ' ' + from.slice(0, 4) : '')
    + ' – vr ' + shortDate.format(new Date(to)) + ' ' + to.slice(0, 4)
}

function ProjectDate({ task, today, current }: {
  task: Pick<TeamProjectLists['current'][number], 'start' | 'end' | 'deadline'>
  today: string
  current: boolean
}) {
  const start = !current && task.start
  const date = start || task.deadline || task.end
  if (!date) return null
  const days = (Date.parse(date) - Date.parse(today)) / 86400000
  if (!Number.isFinite(days)) return null
  const formatted = shortDate.format(new Date(date))
  const kind = start ? 'Start' : task.deadline ? 'Deadline' : 'Einde planning'
  const urgent = kind === 'Deadline' && days <= 1
  const text = start ? 'Start ' + formatted : !task.deadline ? 't/m ' + formatted
    : days === 0 ? 'Vandaag' : days === 1 ? 'Morgen' : formatted
  const description = kind + ' · ' + formatted + (urgent && days < 0 ? ' · verlopen' : '')
  return <time dateTime={date} title={description} aria-label={description}
    className={styles.date} data-urgency={urgent ? days === 1 ? 'soon' : 'due' : undefined}>{text}</time>
}

const LinkedItemStatus = dynamic(() => import('./BoardTable').then(m => m.LinkedItemStatus), { ssr: false })
const LinkedItemDetailDrawer = dynamic(() => import('./BoardTable').then(m => m.LinkedItemDetailDrawer), { ssr: false })

function byAgenda(rows: TeamProjectLists['current']) {
  const groups = new Map<string, typeof rows>()
  for (const row of rows) {
    const group = groups.get(row.board)
    if (group) group.push(row)
    else groups.set(row.board, [row])
  }
  return Array.from(groups)
}

export function TodoTeamProjects({ children, weekOffset, folds }: {
  children?: ReactNode; weekOffset: number; folds: ReturnType<typeof useCategories>
}) {
  const { allMembers } = useTeam()
  const [detail, setDetail] = useState<{ boardId: string; parentItemId: string; subitemId?: string } | null>(null)
  const [lists, setLists] = useState<TeamProjectLists | null>(null)
  useEffect(() => {
    let today = ''
    const refresh = () => {
      today = calendarDay.format(new Date())
      setLists(teamProjectLists(getBoards().map(b => ({ id: b.id, name: b.name, groups: loadGroups(b.id, []) })), today, loadCategoryOverrides(), weekOffset))
    }
    refresh()
    const offBoards = onBoardsRegistryUpdate(refresh)
    const offCategories = onCategoryOverridesChange(refresh)
    window.addEventListener('yoko-board-update', refresh)
    const timer = window.setInterval(() => { if (today !== calendarDay.format(new Date())) refresh() }, 60_000)
    return () => { offBoards(); offCategories(); window.removeEventListener('yoko-board-update', refresh); window.clearInterval(timer) }
  }, [weekOffset])
  const phases = ['current', 'next'] as const
  const groups = { current: byAgenda(lists?.current ?? []), next: byAgenda(lists?.next ?? []) }
  const agendaIds = phases.flatMap(key => groups[key].map(([board]) => key + ':' + board))
  const columns = children ? [...phases, 'upcoming'] : phases.slice()
  const expand = columns.every(id => folds.closed(id))
  return <>
  <div className={styles.layout}>
  <section className={styles.overview} aria-label="Projecten van het team">
    {phases.map(key => {
      const current = key === 'current'
      const heading = current ? 'Lopende projecten' : weekOffset === 0 ? 'Start volgende week'
        : weekOffset === -1 ? 'Start deze week' : 'Start in de week erna'
      const dates = lists && weekLabel(lists.periods[key])
      const rows = lists?.[key]
      return <section key={key} className={styles.group} data-phase={key}>
        <h2 className={folds.header(key)}>{folds.button(key, heading, <span>
            {heading} {rows && <small>{rows.length}</small>}
            <span className={styles.period}>{dates}</span>
          </span>)}
          {current && <button type="button" className={styles.toggleAll}
            title="Alle projectkolommen" onClick={() => folds.setMany(expand ? [...columns, ...agendaIds] : columns, !expand)}>
            {expand ? 'Alles uitklappen' : 'Alles inklappen'}
          </button>}
        </h2>
        {rows?.length ? groups[key].map(([board, projects]) => {
          const id = key + ':' + board
          const agenda = 'Agenda ' + projects[0].agenda
          return <section key={board} className={styles.agenda}>
            <h3 className={folds.header(id)}>{folds.button(id,agenda,agenda)}</h3>
            <ul>{projects.map(row => {
                const label = (name: string, owners: string[]) => <span className={styles.title}>
                  <span>{name}</span>
                  <span className={styles.crew}>
                    {owners.map(id => <span key={id} title={allMembers.find(m => m.id === id)?.name ?? id}>
                      <UserAvatar memberId={id} size={22} />
                    </span>)}
                  </span>
                </span>
                const renderRow = (task: typeof row.tasks[number], child: boolean) => {
                  const subitemId = child ? task.id : undefined
                  return <div key={(child ? 'task:' : 'project:') + task.id} className={styles.row}>
                    <button type="button" className={child ? styles.task : styles.project} aria-haspopup="dialog"
                      onClick={() => setDetail({boardId: row.board, parentItemId: row.id, subitemId})}>
                      {label(task.name, task.owners)}
                      {lists && <ProjectDate task={task} today={lists.today} current={current} />}
                    </button>
                    <div className={styles.state}>
                      {task.id && <LinkedItemStatus boardId={row.board} parentItemId={row.id}
                        subitemId={subitemId} name={task.name} value={task.status} />}
                    </div>
                  </div>
                }
                return <li key={row.id} style={{ '--project': row.color || 'var(--accent)' } as CSSProperties}>
                  {renderRow(row, false)}
                  {row.tasks.map(task => renderRow(task, true))}
                </li>
            })}</ul>
          </section>
        }) : <p>{!rows ? 'Projecten laden…' : current ? 'Geen lopende projecten.' : 'Geen nieuwe projecten gepland.'}</p>}
      </section>
    })}
    {children}
  </section>
  </div>
  {detail && <LinkedItemDetailDrawer {...detail} onClose={() => setDetail(null)} />}
  </>
}

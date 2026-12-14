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

const LinkedItemDetailDrawer = dynamic(() => import('./BoardTable').then(m => m.LinkedItemDetailDrawer), { ssr: false })

function TaskLines({ source }: { source: HTMLElement }) {
  const [lines, setLines] = useState<string[]>([])
  useEffect(() => {
    const page = source.closest<HTMLElement>('[data-todo-page]')
    if (!page) return
    const grid = page.querySelector('[data-personal-todo-grid]')
    let frame = 0
    function draw() {
      if (!page) return
      const root = page.getBoundingClientRect()
      const origin = source.getBoundingClientRect()
      const bounds = grid?.getBoundingClientRect()
      const seen = new Set<string>()
      const paths: string[] = []
      const {board, parent, sub} = source.dataset
      if (origin.width) page.querySelectorAll<HTMLElement>('[data-todo-parent]').forEach(target => {
        const data = target.dataset
        if (data.todoBoard !== board || data.todoParent !== parent || (sub && sub !== data.todoSub)) return
        const rect = target.getBoundingClientRect()
        if (!rect.width || (bounds && (rect.left < bounds.left || rect.left >= bounds.right))) return
        const key = JSON.stringify([data.todoMember, data.todoSub])
        if (seen.has(key)) return
        seen.add(key)
        const x = origin.left - root.left
        const y = origin.top - root.top + origin.height / 2
        const tx = rect.left - root.left - 2
        const ty = rect.top - root.top + rect.height / 2
        const bend = (bounds?.top ?? rect.top) - root.top - 8
        const gutter = x - 10
        paths.push(`M${x} ${y} Q${gutter} ${y} ${gutter} ${y+10} V${bend-8} Q${gutter} ${bend} ${gutter+8} ${bend} H${tx-16} q8 0 8 8 V${ty-8} q0 8 8 8`)
      })
      setLines(paths)
    }
    const queue = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(draw) }
    const resize = new ResizeObserver(queue)
    resize.observe(page)
    resize.observe(source)
    if (grid) resize.observe(grid)
    const changes = new MutationObserver(queue)
    if (grid) changes.observe(grid, { childList: true, subtree: true, attributes: true })
    grid?.addEventListener('scroll', queue)
    draw()
    return () => {
      resize.disconnect()
      changes.disconnect()
      grid?.removeEventListener('scroll', queue)
      cancelAnimationFrame(frame)
    }
  }, [source])
  return <svg className={styles.lines} aria-hidden="true" fill="none" stroke={source.dataset.color || 'var(--accent)'} strokeWidth="1.5">
    {lines.map((d,i) => <path key={i} d={d} />)}
  </svg>
}

export function TodoTeamProjects({ children, weekOffset }: { children?: ReactNode; weekOffset: number }) {
  const { allMembers } = useTeam()
  const [detail, setDetail] = useState<{ boardId: string; parentItemId: string; subitemId?: string } | null>(null)
  const [hover, setHover] = useState<HTMLElement | null>(null)
  const [pin, setPin] = useState<HTMLElement | null>(null)
  const source = pin || hover
  const folds = useCategories('todo-projects')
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
  return <>
  <section className={styles.overview} aria-label="Projecten van het team">
    {(['current','next'] as const).map(key => {
      const current = key === 'current'
      const heading = current ? (weekOffset ? 'Projecten die week' : 'Lopende projecten') : (weekOffset ? 'Start week erna' : 'Start volgende week')
      const rows = lists?.[key]
      return <section key={key} className={styles.group} data-phase={key}>
        <h2 className={folds.header(key)}>{folds.button(key,heading,heading)} {rows && <small>{rows.length}</small>}</h2>
        {rows?.length ? <ul>{rows.map(row => {
          const label = (name: string, owners: string[]) => <span className={styles.title}>
            <span>{name}</span>
            <span className={styles.crew}>
              {owners.map(id => <span key={id} title={allMembers.find(m => m.id === id)?.name ?? id}>
                <UserAvatar memberId={id} size={22} />
              </span>)}
            </span>
          </span>
          const links = (sub?: string) => ({
            'data-board': row.board, 'data-parent': row.id, 'data-color': row.color, 'data-sub': sub,
            onMouseEnter: (event: React.MouseEvent<HTMLButtonElement>) => setHover(event.currentTarget),
            onMouseLeave: () => setHover(null),
            onFocus: (event: React.FocusEvent<HTMLButtonElement>) => setHover(event.currentTarget),
            onBlur: () => setHover(null),
            onClick: () => { setHover(null); setDetail({boardId: row.board, parentItemId: row.id, subitemId: sub}) }
          })
          const pinned = pin?.dataset.parent === row.id && pin.dataset.board === row.board
          return <li key={JSON.stringify([row.board,row.id])} style={{ '--project': row.color || 'var(--accent)' } as CSSProperties}>
            <div className={styles.head}>
              <button type="button" className={styles.project} aria-haspopup="dialog" {...links()}>
                {label(row.name, row.owners)}
                <small>{row.agenda}</small>
                {lists && <ProjectDate task={row} today={lists.today} current={current} />}
              </button>
              {!!row.owners.length && <button type="button" className={styles.pin} aria-pressed={pinned}
                title="Verbindingen met persoonlijke taken vastzetten" aria-label={'Verbindingen van ' + row.name}
                onClick={e => setPin(pinned ? null : e.currentTarget.previousElementSibling as HTMLElement)}>
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
                  <circle cx="8" cy="3" r="2"/><path d="M8 5v3M3 11V8h10v3"/><circle cx="3" cy="13" r="2"/><circle cx="13" cy="13" r="2"/>
                </svg>
              </button>}
            </div>
            {row.tasks.map(task => <button key={task.id} type="button" className={styles.task} aria-haspopup="dialog" {...links(task.id)}>
              {label(task.name, task.owners)}
              {lists && <ProjectDate task={task} today={lists.today} current={current} />}
            </button>)}
          </li>
        })}</ul> : <p>{!rows ? 'Projecten laden…' : current ? 'Geen lopende projecten.' : 'Geen nieuwe projecten gepland.'}</p>}
      </section>
    })}
    {children}
  </section>
  {source && !detail && <TaskLines source={source} />}
  {detail && <LinkedItemDetailDrawer {...detail} onClose={() => setDetail(null)} />}
  </>
}

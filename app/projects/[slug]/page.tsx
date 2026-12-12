'use client'

import { useState, useEffect } from 'react'
import { useParams } from 'next/navigation'
import BoardTable from '@/components/BoardTable'
import type { BoardGroup, BoardConfig } from '@/lib/boards'
import { loadGroups } from '@/lib/boardStore'
import { saveTimelineEdit as saveGroups } from '@/lib/autoStatus'
import { revertBoardChange } from '@/lib/boardUndo'
import { useBoardTitle } from '@/lib/useBoardTitle'
import { getBoardConfig, onBoardsRegistryUpdate } from '@/lib/boardsRegistry'

/**
 * Dynamische bord-pagina. Werkt voor elke `id` die in de boards-registry
 * staat (Supabase + localStorage fallback). Ingebouwde 5 borden (yoko,
 * pnp, etc.) werken hier ook door — hun config zit in de fallback van
 * de registry.
 */
export default function DynamicBoardPage() {
  const params = useParams()
  const slug   = String(params.slug ?? '')
  return <Agenda key={slug} slug={slug} />
}

function Agenda({ slug }: { slug: string }) {
  const [cfg, setCfg] = useState<BoardConfig | null>(() => getBoardConfig(slug))
  useEffect(() => {
    setCfg(getBoardConfig(slug))
    return onBoardsRegistryUpdate(() => setCfg(getBoardConfig(slug)))
  }, [slug])

  const { title, renameTitle } = useBoardTitle(slug, cfg?.name ?? slug)
  const [groups, setGroups] = useState<BoardGroup[]>([])

  useEffect(() => {
    setGroups(loadGroups(slug, []))
    function onUpdate(e: Event) {
      const ce = e as CustomEvent<{ boardName: string }>
      if (!ce.detail || ce.detail.boardName === slug) {
        setGroups(loadGroups(slug, []))
      }
    }
    function onStorage(event: StorageEvent) {
      if (event.key === null || event.key === `yoko-board-${slug}`) setGroups(loadGroups(slug, []))
    }
    window.addEventListener('yoko-board-update', onUpdate)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener('yoko-board-update', onUpdate)
      window.removeEventListener('storage', onStorage)
    }
  }, [slug])

  function updateGroups(next: BoardGroup[]) {
    // A sibling tab can advance both the cache and its remote baseline
    // before its storage event is delivered (or during an async action).
    // Apply just the action's delta from THIS render to the latest board.
    // Reversing next -> groups is the forward delta groups -> next.
    const current = loadGroups(slug, [])
    const merged = JSON.stringify(current) === JSON.stringify(groups)
      ? next : revertBoardChange(current, next, groups)
    saveGroups(slug, merged)
    setGroups(loadGroups(slug, []))
  }

  if (!cfg) {
    return (
      <div style={{ maxWidth: 800, padding: '64px 36px' }}>
        <h1 style={{ fontSize: 28, fontWeight: 700, color: 'var(--text-primary)', margin: '0 0 12px' }}>Bord niet gevonden</h1>
        <p style={{ color: 'var(--text-muted)', fontSize: 14 }}>
          Het bord <code style={{ background: 'var(--bg-hover)', padding: '2px 6px', borderRadius: 4 }}>{slug}</code> bestaat (nog) niet.
          Voeg hem toe via de + bij Agenda&apos;s in de sidebar.
        </p>
      </div>
    )
  }

  return <BoardTable boardId={slug} title={title} emoji={cfg.emoji} color={cfg.color}
    columns={cfg.columns} groups={groups} onChange={updateGroups} onRenameTitle={renameTitle} />
}

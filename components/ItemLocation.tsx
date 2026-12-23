import { usePathname } from 'next/navigation'
import { BOARD_NAMES, loadGroups, moveItemToBoard } from '@/lib/boardStore'
import { saveTimelineEdit as saveGroups } from '@/lib/autoStatus'
import type { BoardGroup } from '@/lib/boards'
import { getBoardConfig } from '@/lib/boardsRegistry'
import detailStyles from './ItemDetail.module.css'

export function DetailField({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className={detailStyles.detailField}>
    <span>{label}</span>
    {children}
  </div>
}

export function ItemLocation({ boardId, moveId, itemName, isSubitem, isGoogle, allGroups = {}, onClose }: {
  boardId: string; moveId: string; itemName: string; isSubitem: boolean; isGoogle: boolean
  allGroups?: Record<string, BoardGroup[]>; onClose: () => void
}) {
  const demo = usePathname()?.startsWith('/demo')
  if (demo) return null
  const boardGroups = allGroups[boardId] ?? loadGroups(boardId, [])
  const currentGroup = boardGroups.find(g => g.items.some(i => i.id === moveId))
  if (!currentGroup) return null
  const moveLabel = isSubitem
    ? `het hele hoofditem ‘${itemName}’ inclusief alle subitems`
    : `‘${itemName}’`
  return (
    <div className={detailStyles.pair}>
      <DetailField label="Bord">
        <select aria-label="Verplaats naar bord" value={boardId}
          onChange={async event => {
            const target = event.target.value
            if (!target || target === boardId) return
            const targetName = getBoardConfig(target)?.name ?? target
            if (!confirm(`Verplaats ${moveLabel} naar bord ‘${targetName}’?`)) return
            const res = await moveItemToBoard(moveId, boardId, target, allGroups)
            if (!res.ok) return alert(res.message ?? 'Verplaatsen mislukt')
            onClose()
          }}>
          {BOARD_NAMES.map(b => (
            <option key={b} value={b}>{getBoardConfig(b)?.name ?? b}</option>
          ))}
        </select>
      </DetailField>
      {currentGroup && (
        <DetailField label="Groep">
          <select aria-label="Verplaats naar groep" value={currentGroup.id}
            disabled={isGoogle || boardGroups.length < 2}
            onChange={event => {
              const targetGroupId = event.target.value
              if (!targetGroupId || targetGroupId === currentGroup.id) return
              const latest = loadGroups(boardId, boardGroups)
              const target = latest.find(g => g.id === targetGroupId)
              const item = latest.flatMap(g => g.items).find(i => i.id === moveId)
              if (!item || !target) return alert('Item of groep niet gevonden. Vernieuw de planning.')
              if (isSubitem && !confirm(`Verplaats ${moveLabel} naar groep ‘${target.name}’?`)) return
              saveGroups(boardId, latest.map(g => {
                const without = g.items.filter(i => i.id !== moveId)
                if (g.id === targetGroupId) return { ...g, items: [...without, item] }
                return without.length === g.items.length ? g : { ...g, items: without }
              }))
              onClose()
            }}>
            {boardGroups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
          </select>
        </DetailField>
      )}
    </div>
  )
}

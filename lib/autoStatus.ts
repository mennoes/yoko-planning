// Auto-status sweep — zet items waarvan de timeline "nu" is en die nog
// geen status hebben automatisch op 'Working on...'. Idempotent: items met
// een handmatige status (Done / Stuck / etc.) worden niet aangeraakt.

import type { BoardGroup, BoardItem, SubItem } from './boards'
import { loadGroups, saveGroups, pushBoardToRemote } from './boardStore'
import { getBoardIds } from './boardsRegistry'
import { createNotification } from './notificationsStore'
import { autoMoveDoneItems } from './doneAutoMove'
import { isVrijTitle, loadCategoryOverrides } from './workloadCategory'

const WORKING = 'Working on...'
const DONE    = 'Done'
// Vrij/vakantie-items mogen de dag erna automatisch naar Done. Google-
// afspraken handelen hun status uitsluitend in googleSync af (met daar één
// consistente 3-dagenregel); deze client-sweep mag ze niet na de eerste
// render uit Meetings & doorlopend verplaatsen.
const AUTO_DONE_AFTER_DAYS_VRIJ = 0

function isLive(start: string | null | undefined, end: string | null | undefined, today: string): boolean {
  if (!start) return false
  const s = start
  const e = end || start
  return today >= s && today <= e
}

function needsAuto(status: string | undefined | null): boolean {
  const s = (status ?? '').trim()
  return s === '' || s === 'Not started'
}

// Auto-Done — alleen voor Vrij/vakantie. Google-events worden door de
// server-sync afgehandeld; gewone handmatige items bepaalt de gebruiker zelf.
function shouldAutoDone(
  status: string | undefined | null,
  end: string | null | undefined,
  today: string,
  isVrij: boolean,
): boolean {
  const s = (status ?? '').trim()
  if (s === DONE || s === 'Stuck') return false
  if (!isVrij) return false
  if (!end) return false
  const endTs   = Date.parse(end)
  const todayTs = Date.parse(today)
  if (Number.isNaN(endTs) || Number.isNaN(todayTs)) return false
  return (todayTs - endTs) / 86400000 > AUTO_DONE_AFTER_DAYS_VRIJ
}

export async function applyAutoStatus(): Promise<{ changed: number }> {
  const today = new Date().toISOString().slice(0, 10)
  const boardIds = getBoardIds()
  let changed = 0
  const dirty = new Set<string>()
  // Category-overrides lokaal lezen zodat ook items waarvan de naam
  // niet matcht maar die handmatig op 'vrij' zijn gezet via de planning-
  // popup óók als vrij gelden voor auto-Done.
  const catOverrides = loadCategoryOverrides()
  const isItemVrij = (id: string, name: string | undefined | null) =>
    catOverrides[id] === 'vrij' || isVrijTitle(name)

  for (const boardId of boardIds) {
    const groups = loadGroups(boardId, [])
    let boardChanged = false
    const nextGroups: BoardGroup[] = groups.map(g => {
      const items: BoardItem[] = g.items.map(item => {
        let mutated = item
        // Subitems eerst — die rollen niet automatisch op naar de parent
        // (zie eerdere keuze), maar mogen wel zelf hun status oppikken.
        //  - Loopt vandaag → Working on...
        //  - Voor Vrij/vakantie: eind-datum voorbij → Done.
        //    Stuck/Done blijven altijd ongewijzigd.
        if (item.subitems && item.subitems.length > 0) {
          let subChanged = false
          const subs: SubItem[] = item.subitems.map(sub => {
            const subVrij   = isItemVrij(sub.id, sub.name) || isItemVrij(item.id, item.name)
            if (shouldAutoDone(sub.status, sub.endDate ?? sub.startDate, today, subVrij)) {
              subChanged = true
              return { ...sub, status: DONE }
            }
            if (needsAuto(sub.status) && isLive(sub.startDate, sub.endDate, today)) {
              subChanged = true
              return { ...sub, status: WORKING }
            }
            return sub
          })
          if (subChanged) {
            mutated = { ...mutated, subitems: subs }
            changed += subs.filter((s, i) => s.status !== (item.subitems?.[i].status ?? '')).length
            boardChanged = true
          }
        }
        // Parent-item: alleen Vrij/vakantie automatisch afronden. Live items
        // krijgen Working on…; Google-Done wordt centraal in googleSync gezet.
        if (shouldAutoDone(mutated.status, mutated.endDate ?? mutated.startDate, today, isItemVrij(mutated.id, mutated.name))) {
          mutated = { ...mutated, status: DONE }
          changed++
          boardChanged = true
        } else if (needsAuto(mutated.status) && isLive(mutated.startDate, mutated.endDate, today)) {
          mutated = { ...mutated, status: WORKING }
          changed++
          boardChanged = true
        }
        return mutated
      })
      return { ...g, items }
    })
    // autoMoveDoneItems draait ALTIJD, niet alleen wanneer deze sweep zelf
    // iets wijzigde — het restaureert items die een (inmiddels verwijderde)
    // oudere versie van deze functie ooit naar een aparte Done-groep
    // verplaatste, terug naar hun eigen groep. Die restore mag niet
    // wachten tot er toevallig ook een Vrij/Working-on-wijziging in
    // dezelfde board is; anders blijven al-misplaatste items voor altijd
    // vastzitten op een board waar verder niets meer verandert. Idempotent
    // (geeft dezelfde referentie terug als er niets te doen is), dus
    // pushen we alleen als er ECHT iets veranderde.
    const moved = autoMoveDoneItems(nextGroups)
    if (boardChanged || moved !== nextGroups) {
      saveGroups(boardId, moved, { background: true })
      pushBoardToRemote(boardId, moved).catch(() => {})
      dirty.add(boardId)
    }
  }
  void dirty
  return { changed }
}

// Voor items DIE DOOR JEZELF (of het team) zijn aangemaakt, willen we NIET
// automatisch afvinken zoals bij Google-events. Wel een seintje wanneer de
// eind-datum voorbij is en je nog niets hebt afgevinkt. notifyOverdueItems
// stuurt eenmalig een notificatie aan de huidige gebruiker per item — daarna
// stempelen we 't item met expiryNotifiedAt zodat 't niet bij elke pull weer
// een melding triggert.
export async function notifyOverdueItems(currentMemberId: string | null | undefined): Promise<{ notified: number }> {
  if (!currentMemberId) return { notified: 0 }
  const todayIso = new Date().toISOString().slice(0, 10)
  const boardIds = getBoardIds()
  let notified = 0

  for (const boardId of boardIds) {
    const groups = loadGroups(boardId, [])
    let boardChanged = false
    const nextGroups: BoardGroup[] = groups.map(g => {
      const items = g.items.map(item => {
        // Skip Google-items (die handelen we via auto-Done in googleSync af)
        if (item.source === 'google') return item
        const owners = item.ownerIds ?? []
        if (!owners.includes(currentMemberId)) return item
        const end = item.endDate ?? item.startDate ?? null
        if (!end) return item
        if (end >= todayIso) return item                       // nog niet voorbij
        const status = (item.status ?? '').trim()
        if (status === 'Done' || status === 'Stuck') return item
        const stamped = item as BoardItem & { expiryNotifiedAt?: string }
        if (stamped.expiryNotifiedAt) return item              // al genotificeerd

        createNotification({
          recipientId: currentMemberId,
          actorId:     null,
          kind:        'comment',
          contextKind: 'board_item',
          contextId:   item.id,
          href:        `/projects/${boardId}`,
          body:        `'${item.name}' is over z'n eind-datum — klaar?`,
        }).catch(() => {})

        notified++
        boardChanged = true
        return { ...item, expiryNotifiedAt: todayIso } as BoardItem
      })
      return { ...g, items }
    })
    if (boardChanged) {
      saveGroups(boardId, nextGroups, { background: true })
      pushBoardToRemote(boardId, nextGroups).catch(() => {})
    }
  }
  return { notified }
}

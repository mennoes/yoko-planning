'use client'
import { renameBoard } from './boardsRegistry'

// Beide bordpagina's volgen de registry al. Gebruik diezelfde naam in
// de kop: de sidebar-volgorde in localStorage is geen titelregister.
export function useBoardTitle(key: string, title: string) {
  async function renameTitle(label: string) {
    const clean = label.trim()
    if (!clean || clean === title) return
    const reason = await renameBoard(key, clean).catch(() => 'Geen verbinding met de server.')
    if (reason && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('yoko-push-failed', {
        detail: { boardName: key, message: `Naam '${clean}' is niet opgeslagen. ${reason}` },
      }))
    }
  }
  return { title, renameTitle }
}

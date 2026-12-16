'use client'

import { supabase } from './supabase'
import { getCurrentUserId } from './sync'

export type CommentReply = {
  id:        string
  author:    string
  authorId?: string
  body:      string
  createdAt: string
  reactions?: Record<string, string[]>
  personalCompletion?: import('./personalCompletion').PersonalCompletion
}

export type CommentThread = {
  id:        string
  contextId: string  // e.g. page id, project id, 'todo:X'
  quote:     string
  thread:    CommentReply[]
  resolved:  boolean
  createdAt: string
}

export const QUICK_REACTIONS = ['👍', '❤️', '🎉', '🤔', '👀'] as const

export function toggleReaction(reply: CommentReply, emoji: string, memberId: string): CommentReply {
  const reactions = { ...(reply.reactions ?? {}) }
  const arr = new Set(reactions[emoji] ?? [])
  if (arr.has(memberId)) arr.delete(memberId)
  else                   arr.add(memberId)
  if (arr.size === 0) delete reactions[emoji]
  else                reactions[emoji] = [...arr]
  return { ...reply, reactions }
}

const KEY        = 'yoko-comments'
const EVENT_NAME = 'yoko-comments-update'
let memoryOnly: { raw: string | null; comments: CommentThread[] } | null = null
let recoveryRaw: string | null = null

/** Laat alle open schermen hun afgeleide comment-/taakstatus opnieuw lezen. */
export function notifyCommentsUpdate(contextId?: string): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: contextId ? { contextId } : undefined }))
}

export function loadAllComments(): CommentThread[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = localStorage.getItem(KEY)
    if (memoryOnly && raw === memoryOnly.raw) return memoryOnly.comments
    memoryOnly = null
    return raw ? JSON.parse(raw) : []
  } catch { return memoryOnly?.comments ?? [] }
}

export function loadCommentsFor(contextId: string): CommentThread[] {
  return loadAllComments().filter(c => c.contextId === contextId)
}

export function loadComment(id: string): CommentThread | undefined {
  return loadAllComments().find(c => c.id === id)
}

function writeCache(all: CommentThread[], contextId?: string) {
  if (typeof window === 'undefined') return
  commentRevision++
  try {
    if (recoveryRaw !== null && localStorage.getItem(KEY) === recoveryRaw) {
      localStorage.setItem(`${KEY}-unverified-${Date.now()}`, recoveryRaw)
    }
    recoveryRaw = null
    localStorage.setItem(KEY, JSON.stringify(all))
    memoryOnly = null
  } catch {
    // A confirmed personal tick must still be visible on a full device.
    let raw: string | null = null
    try { raw = localStorage.getItem(KEY) } catch {}
    memoryOnly = { raw, comments: all }
  }
  notifyCommentsUpdate(contextId)
}

function inferKind(contextId: string): string {
  if (contextId.startsWith('idea:')) return 'idea'
  if (contextId.startsWith('todo:')) return 'todo'
  if (contextId.startsWith('board:') || contextId.startsWith('board-item:')) return 'board_item'
  if (contextId.startsWith('page:'))  return 'page'
  return 'page'  // pages don't use a prefix in our codebase
}

// Eén rij per reactie: gelijktijdige reacties overschrijven elkaar niet.
export async function addIdeaComment(ideaId: string, author: { memberId: string; name: string }, text: string) {
  return addSingleComment('idea:' + ideaId, 'idea', author, text)
}

export function addRenderComment(contextId: string, author: { memberId: string; name: string }, text: string) {
  return addSingleComment(contextId, 'board_item', author, text)
}

async function addSingleComment(contextId: string, kind: 'idea' | 'board_item', author: { memberId: string; name: string }, text: string) {
  const body = text.trim()
  if (!body || !author.name.trim() || !author.memberId) throw new Error('Naam en reactie zijn verplicht')
  const id = crypto.randomUUID()
  const createdAt = new Date().toISOString()
  const comment: CommentThread = {
    id, contextId, quote: '', resolved: false, createdAt,
    thread: [{ id, author: author.name, authorId: author.memberId, body, createdAt }],
  }
  if (supabase) {
    const userId = await getCurrentUserId()
    if (!userId) throw new Error('Niet ingelogd')
    const { error } = await supabase.from('comments').insert({
      id, context_kind: kind, context_id: comment.contextId, author_id: userId, thread: comment.thread,
    })
    if (error) throw error
  }
  cacheComment(comment)
  return id
}

export function saveComment(c: CommentThread): void {
  cacheComment(c)
  pushCommentRemote(c).catch(() => {})
}

// One independent acknowledgement per account and context. A concurrent click
// never rewrites another colleague's reaction or the project's board row.
export async function applaudPost(contextId: string, memberId: string, name: string) {
  const account = supabase ? await getCurrentUserId() : memberId
  if (!account) throw new Error('Niet ingelogd')
  const id = JSON.stringify([contextId, account])
  const createdAt = new Date().toISOString()
  const comment: CommentThread = {id, contextId, createdAt, resolved:false, quote:'',
    thread:[{id, author:name, authorId:memberId, body:'👏', createdAt}]}
  if (supabase) {
    const {error} = await supabase.from('comments').insert({id, context_kind:'board_item', context_id:contextId, author_id:account, thread:comment.thread})
    if (error && error.code !== '23505') throw error
  }
  cacheComment(comment)
}

export async function withdrawApplause(context:string,memberId:string,legacy?:string) {
  const account=supabase ? await getCurrentUserId() : memberId
  if(!account)throw new Error('Niet ingelogd')
  if(!context.startsWith('studio-applause:') || (legacy && !legacy.startsWith('studio-story:')))throw new Error('Ongeldig applaus')
  const ids=[context,...(legacy?[legacy]:[])].map(key=>JSON.stringify([key,account]))
  if(supabase){
    for(const id of ids){
      const {error}=await supabase.from('comments').delete().eq('author_id',account).eq('id',id)
      if(error)throw error
    }
  }
  writeCache(loadAllComments().filter(c=>!ids.includes(c.id)),context)
}

/** Cache a server-confirmed comment without writing it back to the server. */
export function cacheComment(c: CommentThread): void {
  const all = loadAllComments()
  const idx = all.findIndex(x => x.id === c.id)
  if (idx >= 0) all[idx] = c
  else all.unshift(c)
  writeCache(all, c.contextId)
}

export function deleteComment(id: string): void {
  const previous = loadComment(id)
  const all = loadAllComments().filter(c => c.id !== id)
  writeCache(all, previous?.contextId)
  deleteCommentRemote(id).catch(() => {})
}

export function onCommentsUpdate(handler: (event: Event) => void): () => void {
  if (typeof window === 'undefined') return () => {}
  window.addEventListener(EVENT_NAME, handler)
  window.addEventListener('storage', handler)
  return () => {
    window.removeEventListener(EVENT_NAME, handler)
    window.removeEventListener('storage', handler)
  }
}

export function newCommentId(): string {
  return 'c-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6)
}

// ─── Remote sync ──────────────────────────────────────────────────────────────
type CommentRow = {
  id:           string
  context_kind: string
  context_id:   string
  quote:        string
  thread:       CommentReply[]
  resolved:     boolean
  created_at:   string
}

async function pushCommentRemote(c: CommentThread): Promise<void> {
  if (!supabase) return
  if (!await getCurrentUserId()) return
  await supabase.from('comments').upsert({
    id:           c.id,
    context_kind: inferKind(c.contextId),
    context_id:   c.contextId,
    quote:        c.quote ?? '',
    thread:       c.thread,
    resolved:     c.resolved,
  }, { onConflict: 'id' })
}

async function deleteCommentRemote(id: string): Promise<void> {
  if (!supabase) return
  if (!await getCurrentUserId()) return
  await supabase.from('comments').delete().eq('id', id)
}

type VersionedComment = CommentRow & { version: string }
let commentSnapshot: { userId: string; rows: Map<string, VersionedComment> } | undefined
const commentReads = new Map<string, Promise<boolean>>()
let lastRemoteRefreshAt = 0
let commentRevision = 0
let versionColumnSupported = true

export async function pullCommentsAll(): Promise<boolean> {
  const userId = await getCurrentUserId()
  if (!userId || !supabase) return false
  const pending = commentReads.get(userId)
  if (pending) return pending
  const task = refreshComments(userId)
  commentReads.set(userId, task)
  try { return await task } finally { commentReads.delete(userId) }
}

async function refreshComments(userId: string): Promise<boolean> {
  if (!supabase) return false
  const revision = commentRevision
  const cachedAtStart = localStorage.getItem(KEY)
  const previous = versionColumnSupported && commentSnapshot?.userId === userId ? commentSnapshot.rows : undefined
  const data: VersionedComment[] = []
  for (let offset = 0; ; offset += 500) {
    const columns = !versionColumnSupported ? '*' : previous ? 'id,version:xmin' : '*,version:xmin'
    const page = await supabase.from('comments').select(columns)
      .order('created_at', { ascending: false }).order('id').range(offset, offset + 499)
    if (page.error || !page.data) {
      if (versionColumnSupported && page.error?.message?.includes('xmin')) {
        versionColumnSupported = false
        return refreshComments(userId)
      }
      return false
    }
    if (!previous) data.push(...page.data as unknown as VersionedComment[])
    else {
      const changed: string[] = []
      for (const row of page.data as unknown as VersionedComment[]) {
        const cached = previous.get(row.id)
        if (cached && cached.version === row.version) data.push(cached)
        else changed.push(row.id)
      }
      for (let i = 0; i < changed.length; i += 50) {
        const result = await supabase.from('comments').select('*,version:xmin').in('id', changed.slice(i, i + 50))
        if (result.error || !result.data) return false
        data.push(...result.data as unknown as VersionedComment[])
      }
    }
    if (page.data.length < 500) break
  }
  if (await getCurrentUserId() !== userId) return false
  if (revision !== commentRevision || cachedAtStart !== localStorage.getItem(KEY)) {
    // A confirmed personal tick/realtime change landed after the read began.
    // Keep it visible and re-read once, instead of merging every historic
    // device-only event into every future refresh.
    schedulePull()
    return false
  }
  if (data.length === 0 && !previous && loadAllComments().length) {
    // An empty server is not permission to republish old personal Done
    // events or comments. Keep the legacy snapshot locally for recovery.
    // Keep the old bytes recoverable even if a separate backup will not
    // fit. writeCache then leaves them untouched and publishes the confirmed
    // personal checkboxes in memory rather than displaying old ticks.
    recoveryRaw = cachedAtStart ?? null
  }
  commentSnapshot = { userId, rows: new Map(data.map(row => [row.id, row])) }
  lastRemoteRefreshAt = Date.now()
  const next: CommentThread[] = (data as CommentRow[]).map(r => ({
    id:        r.id,
    contextId: r.context_id,
    quote:     r.quote ?? '',
    thread:    r.thread ?? [],
    resolved:  r.resolved ?? false,
    createdAt: r.created_at,
  }))
  next.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id))
  if (JSON.stringify(loadAllComments()) === JSON.stringify(next)) return true
  writeCache(next)
  return true
}

let channel: ReturnType<NonNullable<typeof supabase>['channel']> | null = null
let pullTimer: ReturnType<typeof setTimeout> | null = null
function schedulePull() {
  if (pullTimer) return
  pullTimer = setTimeout(() => {
    pullTimer = null
    pullCommentsAll().catch(() => {})
  }, 400)
}

function applyRemoteChange(payload: { eventType?: string; new?: unknown; old?: unknown }) {
  const eventType = payload.eventType
  if (eventType === 'DELETE') {
    const id = String((payload.old as { id?: unknown } | null)?.id ?? '')
    if (!id) return
    const previous = loadComment(id)
    writeCache(loadAllComments().filter(comment => comment.id !== id), previous?.contextId)
    lastRemoteRefreshAt = Date.now()
    return
  }
  const row = payload.new as Partial<CommentRow> | null
  if (!row?.id || !row.context_id || !row.created_at || !Array.isArray(row.thread)) {
    // Onvolledige realtime-payload (bijvoorbeeld door een oudere
    // replica-configuratie): herstel één keer via de zuinige versiecheck.
    schedulePull()
    return
  }
  cacheComment({
    id: row.id,
    contextId: row.context_id,
    quote: row.quote ?? '',
    thread: row.thread,
    resolved: row.resolved ?? false,
    createdAt: row.created_at,
  })
  lastRemoteRefreshAt = Date.now()
}

export function subscribeRemoteComments(): () => void {
  if (!supabase) return () => {}
  if (channel) return () => {}
  channel = supabase.channel('comments:all')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'comments' }, applyRemoteChange)
    .subscribe()
  // Realtime verwerkt een wijziging direct uit de payload. Deze langzame
  // controle is uitsluitend herstel voor een laptop die geslapen heeft of
  // tijdelijk z'n websocket kwijt was; vroeger downloadden we elke 30 sec.
  const refreshVisible = () => {
    if (!document.hidden && Date.now() - lastRemoteRefreshAt >= 30 * 60_000) schedulePull()
  }
  const timer = window.setInterval(refreshVisible, 30 * 60_000)
  window.addEventListener('focus', refreshVisible)
  return () => {
    window.clearInterval(timer)
    window.removeEventListener('focus', refreshVisible)
    if (pullTimer) { clearTimeout(pullTimer); pullTimer = null }
    if (supabase && channel) { supabase.removeChannel(channel); channel = null }
  }
}

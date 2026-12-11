'use client'

import { useEffect, useMemo, useState } from 'react'
import { loadCommentsFor, saveComment, newCommentId, onCommentsUpdate, toggleReaction, type CommentThread } from '@/lib/commentsStore'
import { createNotification } from '@/lib/notificationsStore'
import { useProfile } from './ProfileContext'
import { MentionTextarea } from './MentionTextarea'
import { ReactionRow } from './ReactionRow'

// A description remains on the original item so opening a board never
// generates comments, notifications, or a second copy needing sync.
export function useItemComments(itemId: string, notes?: string) {
  const [threads, setThreads] = useState<CommentThread[]>([])
  useEffect(() => {
    const refresh = () => setThreads(loadCommentsFor('board-item:' + itemId))
    refresh()
    return onCommentsUpdate(refresh)
  }, [itemId])
  return useMemo(() => {
    const replies = threads.flatMap(t => t.thread).sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    const text = notes?.trim()
    const pinned = text && !replies.some(r => !r.personalCompletion && r.body?.trim() === text) ? notes : undefined
    return { threads, replies, pinned, preview: pinned ?? replies.at(-1)?.body, count: replies.length + (pinned ? 1 : 0) }
  }, [threads, notes])
}

export function CommentPreview({ text, onOpen }: { text?: string; onOpen: () => void }) {
  return (
    <button type="button" title={text || 'Plaats opmerking'}
      onClick={event => { event.stopPropagation(); onOpen() }}
      style={{ width: '100%', background: 'none', border: 0, color: 'var(--text-secondary)', textAlign: 'left', fontSize: 13, cursor: 'pointer', overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>
      {text || '—'}
    </button>
  )
}

function PinnedComment({ body, onSave }: { body: string; onSave?: (value: string) => void }) {
  const [edit, setEdit] = useState<{ original: string; draft: string } | null>(null)
  const conflict = edit && edit.original !== body
  const button = { background: 'none', border: 0, padding: '4px 0', cursor: 'pointer', color: 'var(--accent)', fontSize: 13, fontWeight: 600 }
  return (
    <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border-light)', borderRadius: 10, padding: '10px 14px 12px', marginBottom: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
        <strong style={{ fontSize: 13, color: 'var(--text-secondary)' }}>Vastgezet</strong>
        {onSave && !edit && <button type="button" style={button} onClick={() => setEdit({ original: body, draft: body })}>Bewerken</button>}
      </div>
      {edit && onSave ? (
        <>
          <textarea autoFocus aria-label="Vastgezette opmerking" rows={3} value={edit.draft}
            onChange={event => setEdit({ ...edit, draft: event.target.value })}
            onKeyDown={event => {
              if (event.key === 'Escape') { event.stopPropagation(); setEdit(null) }
            }}
            style={{ width: '100%', boxSizing: 'border-box', resize: 'vertical', padding: 8, borderRadius: 6, background: 'var(--bg-hover)', color: 'var(--text-primary)', border: '1px solid var(--border)', font: 'inherit' }} />
          {conflict && <p role="alert">Deze opmerking is intussen gewijzigd. Kopieer je tekst en open de opmerking opnieuw.</p>}
          <div style={{ display: 'flex', gap: 16, justifyContent: 'flex-end' }}>
            <button type="button" style={button} onClick={() => setEdit(null)}>Annuleer</button>
            <button type="button" style={button} disabled={!!conflict} onClick={() => {
              if (edit.draft !== body) onSave(edit.draft)
              setEdit(null)
            }}>Opslaan</button>
          </div>
        </>
      ) : <div style={{ fontSize: 15, color: 'var(--text-secondary)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', lineHeight: 1.55 }}>{body}</div>}
    </div>
  )
}

export function ItemComments({ itemId, itemText, notes, onEditNote }: {
  itemId: string
  itemText: string
  notes?: string
  onEditNote?: (value: string) => void
}) {
  const { profile } = useProfile()
  const { threads, replies, pinned, count } = useItemComments(itemId, notes)
  const [newReply, setNewReply] = useState('')
  const [mentionIds, setMentionIds] = useState<string[]>([])
  const thread = threads.find(t => !t.thread.some(r => r.personalCompletion))

  function addReply() {
    const body = newReply.trim()
    if (!body) return
    const reply = {
      id:        newCommentId(),
      author:    profile?.name ?? 'Iemand',
      authorId:  profile?.memberId,
      body,
      createdAt: new Date().toISOString(),
    }
    if (thread) {
      saveComment({ ...thread, thread: [...thread.thread, reply] })
    } else {
      saveComment({
        id:        newCommentId(),
        contextId: 'board-item:' + itemId,
        quote:     itemText,
        thread:    [reply],
        resolved:  false,
        createdAt: new Date().toISOString(),
      })
    }
    for (const rid of mentionIds) {
      createNotification({
        recipientId: rid,
        actorId:     profile?.memberId ?? null,
        kind:        'mention',
        contextKind: 'board_item',
        contextId:   itemId,
        href:        undefined,
        body:        body.length > 90 ? body.slice(0, 90) + '…' : body,
      }).catch(() => {})
    }
    setNewReply('')
    setMentionIds([])
  }

  function deleteReply(replyId: string) {
    const ownerThread = threads.find(t => t.thread.some(r => r.id === replyId && !r.personalCompletion))
    if (!ownerThread) return
    saveComment({ ...ownerThread, thread: ownerThread.thread.filter(r => r.id !== replyId) })
  }

  return (
    <section aria-label="Opmerkingen">
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14 }}>
        <div style={{ fontSize: 12.5, fontWeight: 800, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.07em' }}>
          Opmerkingen
        </div>
        <div style={{ flex: 1, height: 1, background: 'var(--border)' }} />
        <span style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
          {count} {count === 1 ? 'opmerking' : 'opmerkingen'}
        </span>
      </div>

      {pinned && <PinnedComment body={pinned} onSave={onEditNote} />}
      {count === 0 ? (
        <p style={{ fontSize: 14.5, color: 'var(--text-muted)', fontStyle: 'italic', margin: '10px 0 16px' }}>Nog geen opmerkingen. Wees de eerste!</p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14, marginBottom: 14 }}>
          {replies.map(r => {
            const mine = !!profile?.memberId && r.authorId === profile.memberId
            return (
              <div key={r.id} style={{
                position: 'relative',
                background: 'var(--bg-card)', border: '1px solid var(--border-light)',
                borderRadius: 10, padding: '12px 14px',
              }}
                onMouseEnter={e => { const btn = e.currentTarget.querySelector<HTMLElement>('.cmt-del'); if (btn) btn.style.opacity = '1' }}
                onMouseLeave={e => { const btn = e.currentTarget.querySelector<HTMLElement>('.cmt-del'); if (btn) btn.style.opacity = '0' }}>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 4 }}>
                  <strong style={{ fontSize: 14.5, color: 'var(--text-primary)' }}>{r.author}</strong>
                  <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    {new Date(r.createdAt).toLocaleString('nl-NL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>
                <div style={{ fontSize: 15, color: 'var(--text-secondary)', whiteSpace: 'pre-wrap', wordBreak: 'break-word', lineHeight: 1.55 }}>
                  {r.body}
                </div>
                {profile?.memberId && (
                  <ReactionRow
                    reactions={r.reactions}
                    currentMemberId={profile.memberId}
                    onToggle={emoji => {
                      const updatedReply = toggleReaction(r, emoji, profile.memberId!)
                      const ownerThread = threads.find(t => t.thread.some(x => x.id === r.id))
                      if (!ownerThread) return
                      saveComment({
                        ...ownerThread,
                        thread: ownerThread.thread.map(x => x.id === r.id ? updatedReply : x),
                      })
                    }}
                  />
                )}
                {mine && !r.personalCompletion && (
                  <button className="cmt-del" onClick={() => deleteReply(r.id)}
                    title="Verwijder opmerking"
                    style={{ position: 'absolute', top: 8, right: 8, background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', fontSize: 15, padding: '2px 6px', borderRadius: 4, opacity: 0, transition: 'opacity 0.15s' }}
                    onMouseEnter={e => (e.currentTarget.style.color = 'var(--red, #e2445c)')}
                    onMouseLeave={e => (e.currentTarget.style.color = 'var(--text-muted)')}>
                    ×
                  </button>
                )}
              </div>
            )
          })}
        </div>
      )}

      <div>
        <MentionTextarea
          value={newReply}
          onChange={setNewReply}
          onMentionsChange={setMentionIds}
          onSubmit={addReply}
          placeholder="Schrijf een opmerking… (typ @ om iemand te taggen, ⌘+Enter om te plaatsen)"
          rows={2}
        />
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 6 }}>
          <button onClick={addReply} disabled={!newReply.trim()}
            style={{ padding: '8px 16px', borderRadius: 6, border: 'none',
              background: newReply.trim() ? 'var(--accent)' : 'var(--bg-hover)',
              color: newReply.trim() ? '#000' : 'var(--text-muted)',
              fontSize: 14, fontWeight: 700, cursor: newReply.trim() ? 'pointer' : 'not-allowed' }}>
            Plaats opmerking
          </button>
        </div>
      </div>
    </section>
  )
}

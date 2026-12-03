import assert from 'node:assert/strict'
import test from 'node:test'
import { writeCalendarChanges } from '../lib/googleMeetingWrites.ts'

function database(rows) {
  const live = new Map(rows.map(row => [row.id, structuredClone(row)]))
  const writes = []
  return { live, writes, from() {
    let updates, inserts, opts
    const filters = new Map()
    return {
      update(row) { updates = row; return this },
      upsert(rows, options) { inserts = rows; opts = options; return this },
      eq(k, v) { filters.set(k, v); return this },
      async select() {
        const data = []
        if (inserts) {
          assert.equal(opts.ignoreDuplicates, true)
          for (const row of inserts) {
            if (live.has(row.id)) continue
            live.set(row.id, { ...row, updated_at: 'new-version' })
            data.push(live.get(row.id))
          }
        } else {
          assert.ok(filters.has('updated_at'))
          const current = live.get(filters.get('id'))
          if (current && [...filters].every(([k, v]) => current[k] === v)) {
            live.set(current.id, { ...current, ...updates, updated_at: 'new-version' })
            data.push(live.get(current.id))
          }
        }
        writes.push(data)
        return { data }
      },
    }
  } }
}

test('a concurrent desktop Done and timeline change wins over an older Google sync', async () => {
  const before = { id: 'm', status: '', updated_at: 'first', start_date: '2026-10-10' }
  const latest = { ...before, updated_at: 'desktop-saved', status: 'Done', start_date: '2026-10-20' }
  const db = database([latest])
  await assert.rejects(() => writeCalendarChanges(db, [{ ...before, name: 'Google refresh' }], new Map([['m', before]])), /intussen gewijzigd/)
  assert.deepEqual(db.live.get('m'), latest)
})

test('a missed or concurrently inserted Google row is never overwritten', async () => {
  const db = database([{ id: 'm', status: 'Done', updated_at: 'desktop' }])
  await assert.rejects(() => writeCalendarChanges(db, [{ id: 'm', status: 'Open' }], new Map()), /intussen gewijzigd/)
  assert.equal(db.live.get('m').status, 'Done')
  assert.equal(db.live.get('m').updated_at, 'desktop')
})

test('Google writes only actually changed rows, returns the server timestamps, and ignores JSON key order', async () => {
  const row = { id: 'unchanged', updated_at: 'before', extra: { a: 1, b: 2 } }
  const row2 = { id: 'changed', updated_at: 'before', start_date: '2026-10-10' }
  const db = database([row, row2])
  const versions = await writeCalendarChanges(db, [
    { ...row, updated_at: 'client', external_synced_at: 'today', extra: { b: 2, a: 1, optional: undefined } },
    { ...row2, start_date: '2026-10-13' },
    { id: 'new' },
  ], new Map([['unchanged', row], ['changed', row2]]))
  assert.deepEqual([...db.writes.flat().map(row => row.id)].sort(), ['changed', 'new'])
  assert.deepEqual(Object.fromEntries(versions), { unchanged: 'before', changed: 'new-version', new: 'new-version' })
})

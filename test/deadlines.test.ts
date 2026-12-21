import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Deadline } from '../src/shared/types'
import { migrate } from '../src/main/db'
import { DocumentRepo } from '../src/main/db/documents'
import { mergeDeadlines } from '../src/main/deadlines'
import { actionDate, addDays } from '../src/shared/deadlines'
import { Library } from '../src/main/library/library'
import { rebuildFromLibrary } from '../src/main/library/rebuild'
import { makeDoc } from './helpers'

function repo() {
  const db = new DatabaseSync(':memory:')
  migrate(db)
  return { db, docs: new DocumentRepo(db) }
}

function deadline(over: Partial<Deadline> = {}): Deadline {
  return {
    id: crypto.randomUUID(),
    type: 'zahlung',
    due_date: '2026-03-01',
    amount: null,
    notice_days: null,
    description: '',
    done: false,
    ...over
  }
}

describe('date math', () => {
  it('adds days across month, year and leap day', () => {
    expect(addDays('2026-01-31', 1)).toBe('2026-02-01')
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29')
    expect(addDays('2026-03-29', 0)).toBe('2026-03-29')
  })

  it('subtracts the notice period from the due date', () => {
    expect(actionDate({ due_date: '2026-12-31', notice_days: 90 })).toBe('2026-10-02')
    expect(actionDate({ due_date: '2026-12-31', notice_days: null })).toBe('2026-12-31')
    expect(actionDate({ due_date: '2026-12-31', notice_days: 0 })).toBe('2026-12-31')
    expect(actionDate({ due_date: null, notice_days: 30 })).toBeNull()
  })
})

describe('mergeDeadlines', () => {
  it('keeps id and done flag of a deadline with the same type and date', () => {
    const kept = deadline({ id: 'a', done: true })
    const dropped = deadline({ id: 'b', type: 'frist' })
    const merged = mergeDeadlines(
      [kept, dropped],
      [
        { type: 'zahlung', due_date: '2026-03-01', amount: 12.5, notice_days: null, description: 'Rate' },
        { type: 'zahlung', due_date: '2026-04-01', amount: null, notice_days: null, description: '' }
      ]
    )
    expect(merged).toHaveLength(2)
    expect(merged[0]).toEqual({ id: 'a', type: 'zahlung', due_date: '2026-03-01', amount: 12.5, notice_days: null, description: 'Rate', done: true })
    expect(merged[1].id).not.toMatch(/^[ab]$/)
    expect(merged[1].done).toBe(false)
  })

  it('returns an empty list without hints', () => {
    expect(mergeDeadlines([deadline()], [])).toEqual([])
  })
})

describe('deadline storage', () => {
  it('migrates existing rows to an empty list', () => {
    const db = new DatabaseSync(':memory:')
    db.exec('PRAGMA user_version = 0')
    migrate(db)
    db.exec('ALTER TABLE documents DROP COLUMN deadlines; PRAGMA user_version = 2')
    db.exec(`INSERT INTO documents (id, title, relative_path, file_hash, original_filename, mime_type, created_at, updated_at)
      VALUES ('alt', 'Alt', 'a.pdf', 'h', 'a.pdf', 'application/pdf', '2026-01-01', '2026-01-01')`)
    migrate(db)
    expect(new DocumentRepo(db).get('alt')?.deadlines).toEqual([])
  })

  it('round-trips deadlines through insert, update and listAll', () => {
    const { docs } = repo()
    const d = deadline({ id: 'x', amount: 9.99, notice_days: 30, description: 'Kündigen' })
    const doc = makeDoc({ deadlines: [d] })
    docs.insert(doc)
    expect(docs.get(doc.id)?.deadlines).toEqual([d])

    const updated = docs.update(doc.id, { deadlines: [{ ...d, done: true }] })
    expect(updated.deadlines).toEqual([{ ...d, done: true }])
    expect(docs.listAll()[0].deadlines).toEqual([{ ...d, done: true }])
    expect(docs.findByHash(doc.file_hash)?.deadlines).toEqual([{ ...d, done: true }])
  })

  it('stores an empty list for documents from sidecars without deadlines', () => {
    const { docs } = repo()
    const legacy = makeDoc() as Partial<ReturnType<typeof makeDoc>>
    delete legacy.deadlines
    docs.insert(legacy as ReturnType<typeof makeDoc>)
    expect(docs.get(legacy.id!)?.deadlines).toEqual([])
  })

  it('keeps deadlines out of list items', () => {
    const { docs } = repo()
    docs.insert(makeDoc({ deadlines: [deadline()] }))
    expect(docs.list({}).items[0]).not.toHaveProperty('deadlines')
  })
})

describe('upcomingDeadlines', () => {
  it('lists open, dated deadlines of active documents up to the limit, earliest action first', () => {
    const { docs } = repo()
    const a = makeDoc({
      title: 'Vertrag',
      deadlines: [
        deadline({ id: 'kuendigung', type: 'kuendigung', due_date: '2026-12-31', notice_days: 90 }),
        deadline({ id: 'spaeter', due_date: '2027-02-01' }),
        deadline({ id: 'erledigt', due_date: '2026-01-10', done: true }),
        deadline({ id: 'ohne-datum', due_date: null })
      ]
    })
    const b = makeDoc({
      title: 'Rechnung',
      deadlines: [deadline({ id: 'ueberfaellig', due_date: '2026-01-05' }), deadline({ id: 'grenze', due_date: '2027-01-19' })]
    })
    const trashed = makeDoc({ deleted_at: '2026-01-01T00:00:00Z', deadlines: [deadline({ id: 'papierkorb', due_date: '2026-02-01' })] })
    for (const doc of [a, b, trashed]) docs.insert(doc)

    const result = docs.upcomingDeadlines('2027-01-19')
    expect(result.map((d) => d.id)).toEqual(['ueberfaellig', 'kuendigung', 'grenze'])
    expect(result[1]).toMatchObject({ document_id: a.id, document_title: 'Vertrag', due_date: '2026-12-31', action_date: '2026-10-02' })
    expect(result[0]).toMatchObject({ document_id: b.id, action_date: '2026-01-05' })
  })

  it('returns nothing without deadlines', () => {
    const { docs } = repo()
    docs.insert(makeDoc())
    expect(docs.upcomingDeadlines('2099-12-31')).toEqual([])
  })
})

describe('review status in the repo', () => {
  it('filters by status and counts documents to review', () => {
    const { docs } = repo()
    docs.insert(makeDoc({ title: 'a', status: 'review' }))
    docs.insert(makeDoc({ title: 'b', status: 'review' }))
    docs.insert(makeDoc({ title: 'c', status: 'done' }))
    docs.insert(makeDoc({ title: 'd', status: 'review', deleted_at: '2026-01-01T00:00:00Z' }))
    docs.insert(makeDoc({ title: 'e', status: 'error' }))

    expect(docs.list({ status: 'review' }).items.map((d) => d.title).sort()).toEqual(['a', 'b'])
    expect(docs.list({ status: 'error' }).total).toBe(1)
    expect(docs.counts()).toEqual({ total: 4, pending: 0, review: 2, errors: 1 })
  })
})

describe('rebuild with deadlines', () => {
  it('restores deadlines from the sidecar', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ablage-deadlines-'))
    try {
      const lib = new Library(root)
      await lib.ensure()
      const src = join(root, 'in.pdf')
      await writeFile(src, 'a')
      const d = deadline({ id: 'r', done: true })
      const doc = makeDoc({ status: 'review', deadlines: [d], relative_path: await lib.place(src, 'Dokumente/a', '.pdf', true) })
      await lib.writeSidecar(doc)

      const { db, docs } = repo()
      expect(await rebuildFromLibrary(db, docs, lib)).toMatchObject({ restored: 1 })
      expect(docs.get(doc.id)).toMatchObject({ status: 'review', deadlines: [d] })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

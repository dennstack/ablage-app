import type { SQLInputValue } from 'node:sqlite'
import type { Deadline, Document, DocumentListItem, DocumentPage, DocumentQuery, UpcomingDeadline } from '@shared/types'
import { actionDate } from '@shared/deadlines'
import type { WordBox } from '@shared/find'
import { type Db, now } from './index'

const listColumns = `d.id, d.title, d.category_id, d.status, d.status_message, d.ocr_source, d.relative_path,
  d.file_hash, d.original_filename, d.mime_type, d.doc_date, d.sender, d.amount, d.classifier_source,
  d.created_at, d.updated_at, d.deleted_at`

const docColumns = [
  'id', 'title', 'category_id', 'status', 'status_message', 'ocr_text', 'ocr_source', 'relative_path',
  'file_hash', 'original_filename', 'mime_type', 'doc_date', 'sender', 'amount', 'classifier_source',
  'classifier_response', 'deadlines', 'created_at', 'updated_at', 'deleted_at'
] as const

type RestoredStatus = Pick<Document, 'status' | 'status_message'>

type DocumentRow = Omit<Document, 'deadlines'> & { deadlines: string }

function toSql(column: string, value: unknown): SQLInputValue {
  // sidecars written before deadlines existed lack the field
  if (column === 'deadlines') return JSON.stringify(value ?? [])
  return (value ?? null) as SQLInputValue
}

function fromRow(row: unknown): Document | null {
  if (!row) return null
  const r = row as DocumentRow
  return { ...r, deadlines: JSON.parse(r.deadlines) as Deadline[] }
}

/** Snippet highlight delimiters; the renderer splits on them instead of parsing HTML. */
export const MARK_START = '\u0002'
export const MARK_END = '\u0003'

/** Turns user input into an FTS5 query: every word must match as prefix. */
export function toFtsQuery(input: string): string | null {
  const terms = input
    .split(/\s+/)
    .map((t) => t.replace(/"/g, '').trim())
    .filter(Boolean)
  if (terms.length === 0) return null
  return terms.map((t) => `"${t}"*`).join(' ')
}

export class DocumentRepo {
  constructor(private db: Db) {}

  insert(doc: Document): void {
    const placeholders = docColumns.map(() => '?').join(', ')
    this.db
      .prepare(`INSERT INTO documents (${docColumns.join(', ')}) VALUES (${placeholders})`)
      .run(...docColumns.map((c) => toSql(c, doc[c])))
  }

  get(id: string): Document | null {
    return fromRow(this.db.prepare(`SELECT ${docColumns.join(', ')} FROM documents WHERE id = ?`).get(id))
  }

  findByHash(hash: string): Document | null {
    return fromRow(this.db.prepare(`SELECT ${docColumns.join(', ')} FROM documents WHERE file_hash = ?`).get(hash))
  }

  update(id: string, fields: Partial<Omit<Document, 'id'>>): Document {
    const entries = Object.entries(fields).filter(([k]) => (docColumns as readonly string[]).includes(k))
    if (entries.length > 0) {
      const set = [...entries.map(([k]) => `${k} = ?`), 'updated_at = ?'].join(', ')
      this.db
        .prepare(`UPDATE documents SET ${set} WHERE id = ?`)
        .run(...entries.map(([k, v]) => toSql(k, v)), now(), id)
    }
    const doc = this.get(id)
    if (!doc) throw new Error(`document ${id} not found`)
    return doc
  }

  remove(id: string): void {
    this.db.prepare('DELETE FROM documents WHERE id = ?').run(id)
    this.clearTextRefresh(id)
  }

  /** Remembers the status to restore once the text is renewed; an earlier entry wins. */
  markTextRefresh(id: string, before: RestoredStatus): void {
    this.db.prepare('INSERT OR IGNORE INTO text_refresh (id, status, status_message) VALUES (?, ?, ?)').run(id, before.status, before.status_message)
  }

  textRefresh(id: string): RestoredStatus | null {
    const row = this.db.prepare('SELECT status, status_message FROM text_refresh WHERE id = ?').get(id)
    return row ? ({ ...row } as unknown as RestoredStatus) : null
  }

  clearTextRefresh(id: string): void {
    this.db.prepare('DELETE FROM text_refresh WHERE id = ?').run(id)
  }

  /** Words per page, or null if they were never recognized. */
  wordBoxes(hash: string): WordBox[][] | null {
    const row = this.db.prepare('SELECT pages FROM word_boxes WHERE file_hash = ?').get(hash) as { pages: string } | undefined
    return row ? (JSON.parse(row.pages) as WordBox[][]) : null
  }

  saveWordBoxes(hash: string, pages: WordBox[][]): void {
    this.db.prepare('INSERT OR REPLACE INTO word_boxes (file_hash, pages) VALUES (?, ?)').run(hash, JSON.stringify(pages))
  }

  removeWordBoxes(hash: string): void {
    this.db.prepare('DELETE FROM word_boxes WHERE file_hash = ?').run(hash)
  }

  list(query: DocumentQuery, deleted = false): DocumentPage {
    const where: string[] = [deleted ? 'd.deleted_at IS NOT NULL' : 'd.deleted_at IS NULL']
    const params: SQLInputValue[] = []
    let from = 'documents d'
    let snippet = ''
    let order = deleted ? 'd.deleted_at DESC' : 'd.created_at DESC'

    const fts = query.q ? toFtsQuery(query.q) : null
    if (fts) {
      from = 'documents_fts f JOIN documents d ON d.seq = f.rowid'
      where.push('documents_fts MATCH ?')
      params.push(fts)
      snippet = `, snippet(documents_fts, 2, '${MARK_START}', '${MARK_END}', '…', 24) AS snippet`
      order = 'bm25(documents_fts, 10.0, 5.0, 1.0)'
    }
    if (query.category) {
      where.push("(d.category_id = ? OR d.category_id LIKE ? || '\\_%' ESCAPE '\\')")
      params.push(query.category, query.category)
    }
    if (query.status) {
      where.push('d.status = ?')
      params.push(query.status)
    }
    if (query.from) {
      where.push('d.doc_date >= ?')
      params.push(query.from)
    }
    if (query.to) {
      where.push('d.doc_date <= ?')
      params.push(query.to)
    }

    const whereSql = where.join(' AND ')
    const { total } = this.db
      .prepare(`SELECT COUNT(*) AS total FROM ${from} WHERE ${whereSql}`)
      .get(...params) as { total: number }
    const items = this.db
      .prepare(`SELECT ${listColumns}${snippet} FROM ${from} WHERE ${whereSql} ORDER BY ${order} LIMIT ? OFFSET ?`)
      .all(...params, query.limit ?? 50, query.offset ?? 0) as unknown as DocumentListItem[]
    return { items, total }
  }

  listAll(): Document[] {
    return this.db.prepare(`SELECT ${docColumns.join(', ')} FROM documents`).all().map((r) => fromRow(r)!)
  }

  listUnfinished(): string[] {
    const rows = this.db
      .prepare("SELECT id FROM documents WHERE status IN ('pending', 'processing') AND deleted_at IS NULL")
      .all() as { id: string }[]
    return rows.map((r) => r.id)
  }

  countByCategory(): { category_id: string; documents: number; trashed: number }[] {
    return this.db
      .prepare(
        `SELECT category_id,
          COALESCE(SUM(deleted_at IS NULL), 0) AS documents,
          COALESCE(SUM(deleted_at IS NOT NULL), 0) AS trashed
         FROM documents GROUP BY category_id`
      )
      .all() as unknown as { category_id: string; documents: number; trashed: number }[]
  }

  /** Includes trashed documents. */
  idsByCategories(ids: string[]): { id: string; category_id: string; deleted_at: string | null }[] {
    if (ids.length === 0) return []
    return this.db
      .prepare(`SELECT id, category_id, deleted_at FROM documents WHERE category_id IN (${ids.map(() => '?').join(', ')})`)
      .all(...ids) as unknown as { id: string; category_id: string; deleted_at: string | null }[]
  }

  reassignCategory(from: string, to: string): void {
    this.db.prepare('UPDATE documents SET category_id = ?, updated_at = ? WHERE category_id = ?').run(to, now(), from)
  }

  markPending(keys: string[]): void {
    const stmt = this.db.prepare('INSERT OR IGNORE INTO pending_sync (key) VALUES (?)')
    for (const key of keys) stmt.run(key)
  }

  pendingKeys(): string[] {
    return (this.db.prepare('SELECT key FROM pending_sync').all() as { key: string }[]).map((r) => r.key)
  }

  clearPending(key?: string): void {
    if (key === undefined) this.db.exec('DELETE FROM pending_sync')
    else this.db.prepare('DELETE FROM pending_sync WHERE key = ?').run(key)
  }

  counts(): { total: number; pending: number; review: number; errors: number } {
    return this.db
      .prepare(
        `SELECT COUNT(*) AS total,
          COALESCE(SUM(status IN ('pending', 'processing')), 0) AS pending,
          COALESCE(SUM(status = 'review'), 0) AS review,
          COALESCE(SUM(status = 'error'), 0) AS errors
         FROM documents WHERE deleted_at IS NULL`
      )
      .get() as { total: number; pending: number; review: number; errors: number }
  }

  /** Open deadlines of active documents whose action date is on or before `until`, earliest first. */
  upcomingDeadlines(until: string): UpcomingDeadline[] {
    const rows = this.db
      .prepare(
        `SELECT d.id AS document_id, d.title AS document_title, j.value AS deadline
         FROM documents d, json_each(d.deadlines) j
         WHERE d.deleted_at IS NULL
           AND json_extract(j.value, '$.done') = 0
           AND json_extract(j.value, '$.due_date') IS NOT NULL`
      )
      .all() as { document_id: string; document_title: string; deadline: string }[]
    return rows
      .map((r) => {
        const d = JSON.parse(r.deadline) as Deadline
        return { ...d, document_id: r.document_id, document_title: r.document_title, action_date: actionDate(d)! }
      })
      .filter((d) => d.action_date <= until)
      .sort((a, b) => a.action_date.localeCompare(b.action_date))
  }

  suggestions(prefix: string, limit = 8): string[] {
    const p = prefix.trim()
    if (p.length < 2) return []
    const rows = this.db
      .prepare(
        `SELECT value FROM (
           SELECT sender AS value FROM documents WHERE sender LIKE ? || '%' AND deleted_at IS NULL
           UNION SELECT title FROM documents WHERE title LIKE ? || '%' AND deleted_at IS NULL
         ) LIMIT ?`
      )
      .all(p, p, limit) as { value: string }[]
    return rows.map((r) => r.value)
  }
}

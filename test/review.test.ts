import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Category, Document, Settings } from '../src/shared/types'
import type { Categories } from '../src/main/categories'
import type { ClassificationResult } from '../src/main/classifier/types'
import { migrate } from '../src/main/db'
import { DocumentRepo } from '../src/main/db/documents'
import { Library } from '../src/main/library/library'
import { Pipeline, reviewReason, type PipelineDeps } from '../src/main/pipeline/pipeline'
import { makeDoc } from './helpers'

function result(over: Partial<ClassificationResult> = {}): ClassificationResult {
  return {
    category_id: 'rechnung',
    confidence: 0.9,
    title: 'Stromrechnung',
    sender: 'Stadtwerke',
    doc_date: '2026-02-01',
    amount: 80,
    deadlines: [],
    source: 'ollama',
    ...over
  }
}

describe('reviewReason', () => {
  it('trusts Ollama at or above the threshold', () => {
    expect(reviewReason(result({ confidence: 0.6 }), true, 0.6)).toBeNull()
    expect(reviewReason(result({ confidence: 1 }), true, 0.6)).toBeNull()
  })

  it('flags Ollama below the threshold with the confidence in percent', () => {
    expect(reviewReason(result({ confidence: 0.45 }), true, 0.6)).toBe('Unsichere Einordnung (Konfidenz 45 %)')
  })

  it('flags an unknown category before looking at the confidence', () => {
    expect(reviewReason(result({ category_id: 'quatsch', confidence: 1 }), false, 0.6)).toBe('Unbekannte Kategorie „quatsch“')
  })

  it('flags rules only when no keyword matched', () => {
    expect(reviewReason(result({ source: 'rules', confidence: 0.1 }), true, 0.6)).toBeNull()
    expect(reviewReason(result({ source: 'rules', confidence: 0 }), true, 0.6)).toBe('Keine Stichwörter gefunden')
  })
})

describe('Pipeline review and deadlines', () => {
  const list: Category[] = [
    { id: 'rechnung', label: 'Rechnung', keywords: [] },
    { id: 'sonstiges', label: 'Sonstiges', keywords: [] }
  ]
  const categories = {
    topLevel: (id: string) => list.find((c) => c.id === id),
    isKnown: (id: string) => list.some((c) => c.id === id)
  } as unknown as Categories

  let library: Library
  let docs: DocumentRepo
  let pipeline: Pipeline
  let next: ClassificationResult
  let classifyText: () => Promise<ClassificationResult>

  const add = async (over: Partial<Document> = {}): Promise<Document> => {
    const relative_path = `Dokumente/Sonstiges/${crypto.randomUUID()}.txt`
    await mkdir(library.abs('Dokumente/Sonstiges'), { recursive: true })
    await writeFile(library.abs(relative_path), 'inhalt')
    const doc = makeDoc({ relative_path, title: 'datei', status: 'pending', ocr_text: 'Rechnung Nr. 1', ...over })
    docs.insert(doc)
    return doc
  }
  const classify = async (id: string): Promise<Document> => {
    pipeline.enqueue(id, 'classify')
    await pipeline.idle()
    return docs.get(id)!
  }
  const sidecar = async (id: string): Promise<Document> =>
    JSON.parse(await readFile(library.abs(`.ablage/meta/${id}.json`), 'utf8')).document

  beforeEach(async () => {
    library = new Library(await mkdtemp(join(tmpdir(), 'ablage-review-')))
    await library.ensure()
    const db = new DatabaseSync(':memory:')
    migrate(db)
    docs = new DocumentRepo(db)
    next = result()
    classifyText = async () => next
    pipeline = new Pipeline({
      docs,
      categories,
      worker: {},
      library: () => library,
      settings: () => ({ pathTemplate: '{category}/{title}', reviewThreshold: 0.6 }) as Settings,
      classifier: () => ({ classify: () => classifyText() }),
      thumbsDir: join(library.root, 'thumbs'),
      notify: () => undefined,
      saveReferences: async () => undefined
    } as unknown as PipelineDeps)
  })

  afterEach(async () => {
    await rm(library.root, { recursive: true, force: true })
  })

  it('marks a confident classification as done', async () => {
    const doc = await classify((await add()).id)
    expect(doc).toMatchObject({ status: 'done', status_message: null, category_id: 'rechnung', relative_path: 'Dokumente/Rechnung/Stromrechnung.txt' })
  })

  it('puts an uncertain classification into review and records it in the sidecar', async () => {
    next = result({ confidence: 0.3 })
    const doc = await classify((await add()).id)
    expect(doc).toMatchObject({ status: 'review', status_message: 'Unsichere Einordnung (Konfidenz 30 %)' })
    expect(await sidecar(doc.id)).toMatchObject({ status: 'review' })
  })

  it('files an unknown category under sonstiges and asks for review', async () => {
    next = result({ category_id: 'erfunden' })
    const doc = await classify((await add()).id)
    expect(doc).toMatchObject({ status: 'review', category_id: 'sonstiges', status_message: 'Unbekannte Kategorie „erfunden“' })
  })

  it('asks for review when there is no text', async () => {
    const doc = await classify((await add({ ocr_text: '  ' })).id)
    expect(doc).toMatchObject({ status: 'review', status_message: 'Kein Text erkannt – bitte manuell einordnen' })
  })

  it('stores deadlines and keeps the done flag when reclassified', async () => {
    next = result({
      deadlines: [{ type: 'zahlung', due_date: '2026-03-01', amount: 80, notice_days: null, description: 'Abschlag' }]
    })
    const first = await classify((await add()).id)
    expect(first.deadlines).toEqual([
      { id: expect.any(String), type: 'zahlung', due_date: '2026-03-01', amount: 80, notice_days: null, description: 'Abschlag', done: false }
    ])
    expect((await sidecar(first.id)).deadlines).toEqual(first.deadlines)

    await pipeline.updateMetadata(first.id, { deadlines: [{ ...first.deadlines[0], done: true }] })
    next = result({
      deadlines: [
        { type: 'zahlung', due_date: '2026-03-01', amount: 80, notice_days: null, description: 'Abschlag' },
        { type: 'kuendigung', due_date: '2026-12-31', amount: null, notice_days: 30, description: 'Vertragsende' }
      ]
    })
    const second = await classify(first.id)
    expect(second.deadlines).toHaveLength(2)
    expect(second.deadlines[0]).toMatchObject({ id: first.deadlines[0].id, done: true })
    expect(second.deadlines[1]).toMatchObject({ type: 'kuendigung', notice_days: 30, done: false })
  })

  it('keeps a deadline added while the classifier is running', async () => {
    const doc = await add()
    const own = { id: 'eigene', type: 'frist', due_date: '2026-05-05', amount: null, notice_days: null, description: 'Eigene', done: false, manual: true }
    let release!: () => void
    let started!: () => void
    const running = new Promise<void>((r) => (started = r))
    const held = new Promise<void>((r) => (release = r))
    classifyText = async () => {
      started()
      await held
      return next
    }
    const done = classify(doc.id)
    await running
    await pipeline.updateMetadata(doc.id, { deadlines: [own] })
    release()
    expect((await done).deadlines).toEqual([own])
    expect((await sidecar(doc.id)).deadlines).toEqual([own])
  })

  it('confirms a document in review when metadata is edited', async () => {
    const doc = await add({ status: 'review', status_message: 'unsicher' })
    const updated = await pipeline.updateMetadata(doc.id, { title: 'Neu' })
    expect(updated).toMatchObject({ status: 'done', status_message: null, title: 'Neu' })
    expect(await sidecar(doc.id)).toMatchObject({ status: 'done' })
  })

  it('keeps review when only deadlines change', async () => {
    const doc = await add({ status: 'review', status_message: 'unsicher' })
    const updated = await pipeline.updateMetadata(doc.id, { deadlines: [] })
    expect(updated).toMatchObject({ status: 'review', status_message: 'unsicher' })
  })

  it('confirms explicitly without other changes', async () => {
    const doc = await add({ status: 'review', status_message: 'unsicher' })
    expect(await pipeline.confirm(doc.id)).toMatchObject({ status: 'done', status_message: null, title: 'datei' })
  })

  it('leaves the status of other documents alone on confirm', async () => {
    const doc = await add({ status: 'error', status_message: 'kaputt' })
    expect(await pipeline.confirm(doc.id)).toMatchObject({ status: 'error', status_message: 'kaputt' })
  })
})

import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PDFDocument } from 'pdf-lib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Document, Settings } from '../src/shared/types'
import type { Categories } from '../src/main/categories'
import { migrate } from '../src/main/db'
import { DocumentRepo } from '../src/main/db/documents'
import { Library } from '../src/main/library/library'
import { extractText } from '../src/main/ocr/extract'
import type { WorkerBridge } from '../src/main/ocr/workerBridge'
import { Pipeline, type PipelineDeps } from '../src/main/pipeline/pipeline'
import { makeDoc } from './helpers'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const LONG = 'Dieser Text ist lang genug, damit er nicht als fehlender Textlayer gilt.'

/** Pages are told apart by their width. */
async function pdf(...widths: number[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  for (const w of widths) doc.addPage([w, 500])
  return doc.save()
}

async function widths(path: string): Promise<number[]> {
  return (await PDFDocument.load(await readFile(path))).getPages().map((p) => Math.round(p.getWidth()))
}

describe('merging documents', () => {
  let library: Library
  let docs: DocumentRepo
  let pipeline: Pipeline
  const run = vi.fn()
  const classify = vi.fn()

  const add = async (name: string, content: Uint8Array, over: Partial<Document> = {}): Promise<Document> => {
    const relative_path = `Dokumente/${name}`
    await mkdir(dirname(library.abs(relative_path)), { recursive: true })
    await writeFile(library.abs(relative_path), content)
    const doc = makeDoc({ title: name, relative_path, ocr_text: 'alt', ...over })
    docs.insert(doc)
    return doc
  }

  beforeEach(async () => {
    library = new Library(await mkdtemp(join(tmpdir(), 'ablage-merge-')))
    await library.ensure()
    const db = new DatabaseSync(':memory:')
    migrate(db)
    docs = new DocumentRepo(db)
    run.mockReset().mockResolvedValue({ pages: [{ text: LONG }] })
    classify.mockReset()
    pipeline = new Pipeline({
      docs,
      categories: { topLevel: () => undefined, isKnown: () => true } as unknown as Categories,
      worker: { run },
      library: () => library,
      settings: () => ({ pathTemplate: '{title}' }) as Settings,
      classifier: () => ({ classify }),
      thumbsDir: join(library.root, 'thumbs'),
      notify: () => undefined,
      saveReferences: async () => undefined
    } as unknown as PipelineDeps)
  })

  it('appends pages, keeps metadata and trashes the other document', async () => {
    const deadline = { id: 'x', type: 'zahlung', due_date: '2027-01-01', amount: 5, notice_days: null, description: '', done: false }
    const a = await add('a.pdf', await pdf(100, 110), { sender: 'Korrigiert', category_id: 'rechnung', status: 'review', status_message: 'Unsicher' })
    const b = await add('b.pdf', await pdf(200), { deadlines: [deadline] })
    await pipeline.merge(a.id, b.id, 'after')
    await pipeline.idle()

    expect(await widths(library.abs('Dokumente/a.pdf'))).toEqual([100, 110, 200])
    const merged = docs.get(a.id)!
    expect(merged).toMatchObject({ title: 'a.pdf', sender: 'Korrigiert', category_id: 'rechnung', status: 'review', status_message: 'Unsicher', ocr_text: LONG })
    expect(merged.file_hash).toBe(createHash('sha256').update(await readFile(library.abs('Dokumente/a.pdf'))).digest('hex'))
    expect(merged.deadlines).toMatchObject([{ type: 'zahlung', due_date: '2027-01-01' }])
    expect(classify).not.toHaveBeenCalled()

    expect(docs.get(b.id)?.deleted_at).toBeTruthy()
    expect(await widths(library.abs(`.ablage/trash/${b.id}.pdf`))).toEqual([200])
    const sidecar = JSON.parse(await readFile(library.abs(`.ablage/meta/${a.id}.json`), 'utf8')).document
    expect(sidecar).toMatchObject({ file_hash: merged.file_hash, status: 'review' })
  })

  it('inserts pages in front in their order', async () => {
    const a = await add('a.pdf', await pdf(100))
    const b = await add('b.pdf', await pdf(200, 210))
    await pipeline.merge(a.id, b.id, 'before')
    expect(await widths(library.abs('Dokumente/a.pdf'))).toEqual([200, 210, 100])
  })

  it('turns an image into a PDF', async () => {
    const a = await add('foto.png', PNG, { mime_type: 'image/png' })
    await pipeline.appendPdf(a.id, await pdf(300))
    expect(docs.get(a.id)).toMatchObject({ relative_path: 'Dokumente/foto.pdf', mime_type: 'application/pdf' })
    expect(await widths(library.abs('Dokumente/foto.pdf'))).toEqual([842, 300])
    expect(existsSync(library.abs('Dokumente/foto.png'))).toBe(false)
  })

  it('still skips classification when text recognition is retried after a failure', async () => {
    const a = await add('a.pdf', await pdf(100))
    run.mockRejectedValueOnce(new Error('offline'))
    await pipeline.appendPdf(a.id, await pdf(200))
    await pipeline.idle()
    expect(docs.get(a.id)).toMatchObject({ status: 'error', ocr_text: 'alt' })

    pipeline.enqueue(a.id, 'full')
    await pipeline.idle()
    expect(docs.get(a.id)).toMatchObject({ status: 'done', status_message: null, ocr_text: LONG })
    expect(classify).not.toHaveBeenCalled()
  })

  it('changes nothing when a document cannot be merged', async () => {
    const original = await pdf(100)
    const a = await add('a.pdf', original)
    const broken = await add('defekt.pdf', Buffer.from('kein PDF'))
    const text = await add('notiz.txt', Buffer.from('x'), { mime_type: 'text/plain' })
    const active = await add('neu.pdf', await pdf(1), { status: 'processing' })
    await expect(pipeline.merge(a.id, broken.id, 'after')).rejects.toThrow('defekt.pdf')
    await expect(pipeline.merge(a.id, text.id, 'after')).rejects.toThrow('weder PDF noch Bild')
    await expect(pipeline.merge(a.id, active.id, 'after')).rejects.toThrow('wird noch verarbeitet')
    await expect(pipeline.merge(a.id, a.id, 'after')).rejects.toThrow('sich selbst')
    expect(await readFile(library.abs('Dokumente/a.pdf'))).toEqual(Buffer.from(original))
    expect(docs.get(broken.id)?.deleted_at).toBeNull()
  })

  it('detects signed PDFs', async () => {
    const plain = await add('a.pdf', await pdf(100))
    const signed = await add('b.pdf', Buffer.from('%PDF-1.7 << /Type /Sig /ByteRange [0 1 2 3] >>'))
    expect(await pipeline.isSigned(plain.id)).toBe(false)
    expect(await pipeline.isSigned(signed.id)).toBe(true)
  })
})

describe('text of mixed PDFs', () => {
  afterEach(() => vi.unstubAllGlobals())

  const extract = async (pages: { text: string; scanned?: boolean }[]) => {
    const rendered: number[] = []
    const run = async (req: { renderPages?: number[] }) => {
      if (!req.renderPages) return { pages }
      rendered.push(...req.renderPages)
      return { pages: req.renderPages.map((n) => ({ text: '', png: new Uint8Array([n]) })) }
    }
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ message: { content: 'OCR' }, done_reason: 'stop' })))
    const result = await extractText({ run } as unknown as WorkerBridge, new Uint8Array(), '.pdf', { url: 'http://x', model: 'm' })
    return { ...result, rendered }
  }

  it('recognizes only the scanned page of a text PDF', async () => {
    const long = LONG.repeat(3)
    expect(await extract([{ text: long }, { text: '', scanned: true }, { text: long }])).toEqual({
      text: `${long}\n\nOCR\n\n${long}`,
      source: 'ollama-vision',
      rendered: [2]
    })
  })

  it('needs no OCR for a short page without a scan', async () => {
    expect(await extract([{ text: LONG.repeat(3) }, { text: 'Seite 2', scanned: false }])).toMatchObject({ source: 'pdf-text', rendered: [] })
  })

  it('recognizes more than ten scanned pages', async () => {
    const { rendered } = await extract(Array(12).fill({ text: '', scanned: true }))
    expect(rendered).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
  })
})

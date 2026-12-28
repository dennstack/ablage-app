import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import type { CategorySaveResult, Deadline, Document, DocumentPatch, ImportResult, PagePosition, Settings } from '@shared/types'
import type { WordBox } from '@shared/find'
import type { Categories } from '../categories'
import type { ClassificationResult, Classifier } from '../classifier/types'
import type { DocumentRepo } from '../db/documents'
import { now } from '../db'
import { mergeDeadlines } from '../deadlines'
import { DIRS, type Library } from '../library/library'
import { isSignedPdf, mergeToPdf, type MergePart } from '../library/merge'
import { renderTemplate, stripExtension } from '../lib/naming'
import { extractText, fileKind, mimeFor } from '../ocr/extract'
import type { WorkerBridge } from '../ocr/workerBridge'
import { Gate, SerialQueue } from './queue'

/** Journal key for `.ablage/references.json`; document keys are UUIDs. */
export const REFERENCES_SYNC_KEY = 'references'

/** Why a classification needs a human look, or null when it can be trusted. */
export function reviewReason(result: ClassificationResult, knownCategory: boolean, threshold: number): string | null {
  if (!knownCategory) return `Unbekannte Kategorie „${result.category_id}“`
  // keyword scores are not calibrated; only a miss is a reliable signal
  if (result.source === 'rules') return result.confidence === 0 ? 'Keine Stichwörter gefunden' : null
  if (result.confidence < threshold) return `Unsichere Einordnung (Konfidenz ${Math.round(result.confidence * 100)} %)`
  return null
}

const WORDS_TIMEOUT_MS = 15 * 60_000

export interface PipelineDeps {
  docs: DocumentRepo
  categories: Categories
  worker: WorkerBridge
  library: () => Library
  settings: () => Settings
  classifier: () => Classifier
  thumbsDir: string
  notify: (id: string) => void
  saveReferences: () => Promise<void>
}

export class Pipeline {
  private queue = new SerialQueue()
  private gate = new Gate()
  private stopping = false
  private merges: Promise<unknown> = Promise.resolve()
  private wordJobs = new Map<string, Promise<WordBox[][]>>()

  constructor(private d: PipelineDeps) {}

  thumbPath(id: string): string {
    return join(this.d.thumbsDir, `${id}.png`)
  }

  /** Relative path (without extension) a document should live at. */
  targetBase(doc: Pick<Document, 'id' | 'category_id' | 'doc_date' | 'sender' | 'title'>): string {
    const top = this.d.categories.topLevel(doc.category_id)
    const rendered = renderTemplate(this.d.settings().pathTemplate, {
      category: top?.label ?? doc.category_id,
      date: doc.doc_date,
      sender: doc.sender,
      title: doc.title,
      id: doc.id
    })
    return `${DIRS.documents}/${rendered}`
  }

  importFile(src: string, move: boolean): Promise<ImportResult> {
    return this.gate.shared(() => this.doImportFile(src, move))
  }

  private async doImportFile(src: string, move: boolean): Promise<ImportResult> {
    const file = basename(src)
    const library = this.d.library()
    try {
      const data = await readFile(src)
      const hash = createHash('sha256').update(data).digest('hex')
      const existing = this.d.docs.findByHash(hash)
      if (existing) {
        if (move) await library.moveInboxFile(src, DIRS.inboxDuplicates)
        return { file, status: 'duplicate', existing_id: existing.id, existing_title: existing.title }
      }

      const ext = extname(file).toLowerCase()
      const ts = now()
      const doc: Document = {
        id: randomUUID(),
        title: stripExtension(file),
        category_id: 'sonstiges',
        status: 'pending',
        status_message: null,
        ocr_text: null,
        ocr_source: null,
        relative_path: '',
        file_hash: hash,
        original_filename: file,
        mime_type: mimeFor(ext),
        doc_date: null,
        sender: null,
        amount: null,
        classifier_source: null,
        classifier_response: null,
        deadlines: [],
        created_at: ts,
        updated_at: ts,
        deleted_at: null
      }
      doc.relative_path = await library.place(src, this.targetBase(doc), ext, move)
      this.d.docs.insert(doc)
      await library.writeSidecar(doc)
      this.d.notify(doc.id)
      this.enqueue(doc.id, 'full')
      return { file, status: 'queued', id: doc.id }
    } catch (err) {
      if (move) await library.moveInboxFile(src, DIRS.inboxFailed).catch(() => undefined)
      return { file, status: 'error', error: (err as Error).message }
    }
  }

  enqueue(id: string, mode: 'full' | 'classify'): void {
    this.queue.push(`${mode}:${id}`, async () => {
      await this.merges
      await this.gate.shared(() => this.process(id, mode))
    })
  }

  /** Resolves once every queued job has run. */
  idle(): Promise<void> {
    return this.queue.idle()
  }

  resumeUnfinished(): void {
    for (const id of this.d.docs.listUnfinished()) this.enqueue(id, 'full')
  }

  private setStatus(id: string, status: Document['status'], message: string | null): Document {
    const doc = this.d.docs.update(id, { status, status_message: message })
    this.d.notify(id)
    return doc
  }

  private async process(id: string, mode: 'full' | 'classify'): Promise<void> {
    if (this.stopping) return
    let doc = this.d.docs.get(id)
    if (!doc || doc.deleted_at) return
    const library = this.d.library()
    const settings = this.d.settings()

    try {
      let text = doc.ocr_text ?? ''
      if (mode === 'full' || !doc.ocr_text) {
        doc = this.setStatus(id, 'processing', 'Text wird extrahiert')
        const data = new Uint8Array(await readFile(library.abs(doc.relative_path)))
        const extracted = await extractText(
          this.d.worker,
          data,
          extname(doc.relative_path),
          { url: settings.ollamaUrl, model: settings.ollamaVisionModel },
          {
            onProgress: (msg) => this.setStatus(id, 'processing', msg),
            onThumbnail: async (png) => {
              await mkdir(this.d.thumbsDir, { recursive: true })
              await writeFile(this.thumbPath(id), png)
            }
          }
        )
        text = extracted.text
        doc = this.d.docs.update(id, { ocr_text: text || null, ocr_source: extracted.source })

        const restored = this.d.docs.textRefresh(id)
        if (restored) {
          doc = this.d.docs.update(id, restored)
          this.d.docs.clearTextRefresh(id)
          await library.writeSidecar(doc)
          this.d.notify(id)
          return
        }
      }

      if (!text.trim()) {
        doc = this.d.docs.update(id, { status: 'review', status_message: 'Kein Text erkannt – bitte manuell einordnen' })
        await library.writeSidecar(doc)
        this.d.notify(id)
        return
      }

      this.setStatus(id, 'processing', 'Wird klassifiziert')
      const result = await this.d.classifier().classify(text)
      const known = this.d.categories.isKnown(result.category_id)
      const category = known ? result.category_id : 'sonstiges'
      const review = reviewReason(result, known, settings.reviewThreshold)
      const sender = result.sender ?? doc.sender
      const docDate = result.doc_date ?? doc.doc_date
      // without an LLM title keep the filename; date and sender are already part of the path template
      const title = result.title ?? doc.title
      const next = { ...doc, category_id: category, sender, doc_date: docDate, title }

      const rel = await library.relocate(doc.relative_path, this.targetBase(next))
      doc = this.d.docs.update(id, {
        category_id: category,
        sender,
        doc_date: docDate,
        amount: result.amount ?? doc.amount,
        title,
        relative_path: rel,
        classifier_source: result.source,
        classifier_response: JSON.stringify(result, null, 2),
        // read again: the user may have edited deadlines while the model was running
        deadlines: mergeDeadlines(this.d.docs.get(id)?.deadlines ?? [], result.deadlines),
        status: review ? 'review' : 'done',
        status_message: review
      })
      await library.writeSidecar(doc)
      this.d.notify(id)
    } catch (err) {
      // Shutdown tears down the worker; the document resumes on next launch.
      if (this.stopping) return
      console.error(`processing ${id} failed:`, err)
      const failed = this.setStatus(id, 'error', (err as Error).message)
      await library.writeSidecar(failed).catch(() => undefined)
    }
  }

  async words(id: string): Promise<WordBox[][]> {
    const doc = this.d.docs.get(id)
    if (!doc) throw new Error(`document ${id} not found`)
    const hash = doc.file_hash
    const cached = this.d.docs.wordBoxes(hash)
    if (cached) return cached
    let job = this.wordJobs.get(hash)
    if (!job) {
      job = this.recognizeWords(id, hash).finally(() => this.wordJobs.delete(hash))
      this.wordJobs.set(hash, job)
    }
    return job
  }

  /** Only reading the file holds the gate; recognition can take minutes. */
  private async recognizeWords(id: string, hash: string): Promise<WordBox[][]> {
    const { data, kind } = await this.gate.shared(async () => {
      const path = this.d.docs.get(id)?.relative_path
      if (!path) throw new Error(`document ${id} not found`)
      return { data: new Uint8Array(await readFile(this.d.library().abs(path))), kind: fileKind(extname(path)) }
    })
    if (kind === 'other') return []
    const { pages } = await this.d.worker.run({ kind, data, words: true }, WORDS_TIMEOUT_MS)
    const words = pages.map((p) => p.words ?? [])
    // purged or shut down in the meantime
    if (!this.stopping && this.d.docs.get(id)) this.d.docs.saveWordBoxes(hash, words)
    return words
  }

  /** Editing metadata other than deadlines counts as confirming a document in review. */
  updateMetadata(id: string, patch: DocumentPatch): Promise<Document> {
    return this.edit(id, patch, Object.keys(patch).some((k) => k !== 'deadlines'))
  }

  confirm(id: string): Promise<Document> {
    return this.edit(id, {}, true)
  }

  /** Moves first, so a failed move leaves the document, its DB row and its sidecar untouched. */
  private edit(id: string, patch: DocumentPatch, confirm: boolean): Promise<Document> {
    return this.gate.shared(async () => {
      const library = this.d.library()
      const before = this.d.docs.get(id)
      if (!before) throw new Error(`document ${id} not found`)
      const rel = before.deleted_at ? before.relative_path : await library.relocate(before.relative_path, this.targetBase({ ...before, ...patch }))
      const fields: Partial<Document> = { ...patch }
      if (rel !== before.relative_path) fields.relative_path = rel
      if (confirm && before.status === 'review') Object.assign(fields, { status: 'done', status_message: null })
      const doc = this.d.docs.update(id, fields)
      try {
        await library.writeSidecar(doc)
        this.d.docs.clearPending(id)
      } catch (err) {
        this.d.docs.markPending([id])
        throw err
      }
      this.d.notify(id)
      return doc
    })
  }

  /** Adds the pages of another document, which then moves to the trash. */
  merge(id: string, otherId: string, position: PagePosition): Promise<void> {
    return this.serialMerge(async () => {
      if (id === otherId) throw new Error('Ein Dokument kann nicht mit sich selbst zusammengeführt werden')
      const other = this.mergeable(otherId)
      await this.addPages(id, await this.part(other), position, other.deadlines)
      await this.doTrash(otherId).catch((err: Error) => {
        throw new Error(`Seiten übernommen, aber „${other.title}“ konnte nicht in den Papierkorb verschoben werden: ${err.message}`)
      })
    })
  }

  appendPdf(id: string, data: Uint8Array): Promise<void> {
    return this.serialMerge(() => this.addPages(id, { title: 'Scan', data, ext: '.pdf' }, 'after', []))
  }

  async isSigned(id: string): Promise<boolean> {
    const doc = this.d.docs.get(id)
    if (!doc || doc.mime_type !== 'application/pdf') return false
    return isSignedPdf(await readFile(this.d.library().abs(doc.relative_path)))
  }

  private serialMerge(fn: () => Promise<void>): Promise<void> {
    const run = this.merges.then(() => this.gate.shared(fn))
    this.merges = run.catch(() => undefined)
    return run
  }

  private mergeable(id: string): Document {
    const doc = this.d.docs.get(id)
    if (!doc || doc.deleted_at) throw new Error('Dokument nicht gefunden')
    const queued = this.queue.has(`full:${id}`) || this.queue.has(`classify:${id}`)
    if (queued || doc.status === 'pending' || doc.status === 'processing') throw new Error(`„${doc.title}“ wird noch verarbeitet`)
    return doc
  }

  private async part(doc: Document): Promise<MergePart> {
    return { title: doc.title, data: await readFile(this.d.library().abs(doc.relative_path)), ext: extname(doc.relative_path) }
  }

  /** Keeps the metadata; only the text is recognized again. */
  private async addPages(id: string, added: MergePart, position: PagePosition, deadlines: Deadline[]): Promise<void> {
    const library = this.d.library()
    const before = this.mergeable(id)
    const data = await mergeToPdf(await this.part(before), added, position, async (image) => {
      const { pages } = await this.d.worker.run({ kind: 'image', data: image, toJpeg: true })
      if (!pages[0]?.jpeg) throw new Error('Bild konnte nicht umgewandelt werden')
      return pages[0].jpeg
    })

    const current = this.mergeable(id)
    const rel = await library.replace(current.relative_path, data, '.pdf')
    // a document that failed before it was classified still needs the full run
    if (current.status !== 'error') this.d.docs.markTextRefresh(id, { status: current.status, status_message: current.status_message })
    const known = new Set(current.deadlines.map((x) => `${x.type}|${x.due_date}`))
    const doc = this.d.docs.update(id, {
      relative_path: rel,
      mime_type: mimeFor('.pdf'),
      file_hash: createHash('sha256').update(data).digest('hex'),
      deadlines: [...current.deadlines, ...deadlines.filter((x) => !known.has(`${x.type}|${x.due_date}`)).map((x) => ({ ...x, id: randomUUID() }))],
      status: 'pending',
      status_message: null
    })
    this.d.docs.removeWordBoxes(current.file_hash)
    await library.writeSidecar(doc).catch(() => this.d.docs.markPending([id]))
    if (rel !== current.relative_path) {
      await library.deleteFile(current.relative_path).catch((err) => console.error('removing the replaced file failed:', err))
    }
    this.d.notify(id)
    this.enqueue(id, 'full')
  }

  /** Blocks all file and document changes while `fn` runs. */
  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    return this.gate.exclusive(fn)
  }

  /** Works off the journal; entries that fail stay for the next attempt. Caller holds `exclusive`. */
  async syncPending(): Promise<CategorySaveResult> {
    const result: CategorySaveResult = { moved: 0, failed: [] }
    for (const key of this.d.docs.pendingKeys()) {
      if (this.stopping) break
      if (key === REFERENCES_SYNC_KEY) {
        try {
          await this.d.saveReferences()
          this.d.docs.clearPending(key)
        } catch (err) {
          result.failed.push({ id: key, title: 'Referenzliste', message: (err as Error).message })
        }
        continue
      }
      const before = this.d.docs.get(key)
      if (!before) {
        this.d.docs.clearPending(key)
        continue
      }
      try {
        if (await this.syncDocument(before)) result.moved++
      } catch (err) {
        result.failed.push({ id: key, title: before.title, message: (err as Error).message })
      }
      this.d.notify(key)
    }
    return result
  }

  /** The sidecar is written even after a failed move: a rebuild must not restore a deleted category. */
  private async syncDocument(before: Document): Promise<boolean> {
    const library = this.d.library()
    let doc = before
    let moveError: Error | null = null
    if (!doc.deleted_at) {
      try {
        const rel = await library.relocate(await this.locate(doc), this.targetBase(doc))
        if (rel !== doc.relative_path) doc = this.d.docs.update(doc.id, { relative_path: rel })
      } catch (err) {
        moveError = err as Error
      }
    }
    await library.writeSidecar(doc)
    if (moveError) throw moveError
    this.d.docs.clearPending(doc.id)
    return doc.relative_path !== before.relative_path
  }

  /** A crash can land between moving a file and recording its new path. */
  private async locate(doc: Document): Promise<string> {
    const library = this.d.library()
    if (await library.fileExists(doc.relative_path)) return doc.relative_path
    const candidate = `${this.targetBase(doc)}${extname(doc.relative_path)}`
    if (!(await library.fileExists(candidate))) return doc.relative_path
    const hash = createHash('sha256').update(await readFile(library.abs(candidate))).digest('hex')
    return hash === doc.file_hash ? candidate : doc.relative_path
  }

  /** Retries what a previous session left in the journal. */
  resumeSync(): void {
    if (this.d.docs.pendingKeys().length === 0) return
    void this.exclusive(() => this.syncPending()).catch((err) => console.error('resuming sync failed:', err))
  }

  trash(id: string): Promise<void> {
    return this.gate.shared(() => this.doTrash(id))
  }

  private async doTrash(id: string): Promise<void> {
    const doc = this.d.docs.get(id)
    if (!doc || doc.deleted_at) return
    const library = this.d.library()
    const rel = await library.moveToTrash(doc.relative_path, id)
    const updated = this.d.docs.update(id, { relative_path: rel, deleted_at: now() })
    await library.writeSidecar(updated)
    this.d.notify(id)
  }

  restore(id: string): Promise<void> {
    return this.gate.shared(async () => {
      const doc = this.d.docs.get(id)
      if (!doc || !doc.deleted_at) return
      const library = this.d.library()
      const rel = await library.relocate(doc.relative_path, this.targetBase(doc))
      const updated = this.d.docs.update(id, { relative_path: rel, deleted_at: null })
      await library.writeSidecar(updated)
      this.d.notify(id)
    })
  }

  purge(id: string): Promise<void> {
    return this.gate.shared(async () => {
      const doc = this.d.docs.get(id)
      if (!doc) return
      const library = this.d.library()
      await library.deleteFile(doc.relative_path)
      await library.deleteSidecar(id)
      await rm(this.thumbPath(id), { force: true })
      this.d.docs.remove(id)
      this.d.docs.removeWordBoxes(doc.file_hash)
      this.d.notify(id)
    })
  }

  /** Stops after the current document; the journal resumes the rest on next launch. */
  shutdown(): Promise<void> {
    this.stopping = true
    return this.gate.exclusive(async () => undefined)
  }
}

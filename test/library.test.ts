import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { migrate } from '../src/main/db'
import { DocumentRepo } from '../src/main/db/documents'
import { ReferenceRepo } from '../src/main/db/references'
import { Library } from '../src/main/library/library'
import { rebuildFromLibrary, writeReferencesSnapshot } from '../src/main/library/rebuild'
import { makeDoc } from './helpers'

let root: string
let lib: Library

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ablage-'))
  lib = new Library(root)
  await lib.ensure()
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('Library', () => {
  it('creates the folder structure', async () => {
    expect(await readdir(root)).toEqual(expect.arrayContaining(['Eingang', 'Dokumente', '.ablage']))
  })

  it('places files with collision suffix and relocates them', async () => {
    const src = join(root, 'in.pdf')
    await writeFile(src, 'a')
    const a = await lib.place(src, 'Dokumente/Rechnung/2024/x', '.pdf', false)
    const b = await lib.place(src, 'Dokumente/Rechnung/2024/x', '.pdf', false)
    expect(a).toBe('Dokumente/Rechnung/2024/x.pdf')
    expect(b).toBe('Dokumente/Rechnung/2024/x_2.pdf')

    const moved = await lib.relocate(b, 'Dokumente/Vertrag/2023/y')
    expect(moved).toBe('Dokumente/Vertrag/2023/y.pdf')
    expect(await lib.relocate(moved, 'Dokumente/Vertrag/2023/y')).toBe(moved)
  })

  it('prunes empty directories after moving', async () => {
    const src = join(root, 'in.pdf')
    await writeFile(src, 'a')
    const rel = await lib.place(src, 'Dokumente/Alt/2020/x', '.pdf', true)
    await lib.relocate(rel, 'Dokumente/Neu/x')
    expect(await readdir(lib.abs('Dokumente'))).toEqual(['Neu'])
  })
})

describe('case variants', () => {
  it('moves a case-only rename and is stable afterwards', async () => {
    const src = join(root, 'case.pdf')
    await writeFile(src, 'a')
    const rel = await lib.place(src, 'Dokumente/Rechnung/x', '.pdf', true)
    const moved = await lib.relocate(rel, 'Dokumente/RECHNUNG/x')
    expect(moved).toBe('Dokumente/RECHNUNG/x.pdf')
    expect(await lib.relocate(moved, 'Dokumente/RECHNUNG/x')).toBe(moved)
    expect(await lib.fileExists(moved)).toBe(true)
  })

  it('does not overwrite a different file at a case variant', async () => {
    const a = join(root, 'a.pdf')
    const b = join(root, 'b.pdf')
    await writeFile(a, 'a')
    await writeFile(b, 'b')
    const first = await lib.place(a, 'Dokumente/Foo/x', '.pdf', true)
    const second = await lib.place(b, 'Dokumente/foo/x', '.pdf', true)
    expect(await lib.relocate(second, 'Dokumente/Foo/x')).toBe('Dokumente/Foo/x_2.pdf')
    expect(await lib.fileExists(first)).toBe(true)
  })
})

describe('rebuild', () => {
  it('restores documents and references from the library', async () => {
    const db = new DatabaseSync(':memory:')
    migrate(db)
    const refs = new ReferenceRepo(db)

    const src = join(root, 'in.pdf')
    await writeFile(src, 'a')
    const present = makeDoc({ title: 'Vorhanden', relative_path: await lib.place(src, 'Dokumente/a', '.pdf', true) })
    const missing = makeDoc({ title: 'Fehlt', relative_path: 'Dokumente/weg.pdf' })
    await lib.writeSidecar(present)
    await lib.writeSidecar(missing)
    refs.createFolder({ code: 'F1', label: 'Ordner', location: null })
    await writeReferencesSnapshot(db, lib)

    const fresh = new DatabaseSync(':memory:')
    migrate(fresh)
    const freshDocs = new DocumentRepo(fresh)
    const result = await rebuildFromLibrary(fresh, freshDocs, lib)
    expect(result).toMatchObject({ restored: 1, missing: 1 })
    expect(freshDocs.get(present.id)?.title).toBe('Vorhanden')
    expect(new ReferenceRepo(fresh).listFolders()).toHaveLength(1)
  })
})

describe('concurrent file changes', () => {
  it('imports into a folder that is being pruned', async () => {
    const src = join(root, 'in.txt')
    await writeFile(src, 'x')
    // the window is tiny, so start the import at varying points of the move
    const importAfter = async (ticks: number, base: string): Promise<string> => {
      for (let t = 0; t < ticks; t++) await new Promise((r) => setImmediate(r))
      return lib.place(src, base, '.txt', false)
    }
    for (let i = 0; i < 300; i++) {
      const old = await lib.place(src, `Dokumente/Sonstiges/ohne-datum/alt${i}`, '.txt', false)
      const [moved, placed] = await Promise.all([
        lib.relocate(old, `Dokumente/Rechnung/neu${i}`),
        importAfter(i % 15, `Dokumente/Sonstiges/ohne-datum/import${i}`)
      ])
      expect(await lib.fileExists(moved)).toBe(true)
      expect(await lib.fileExists(placed)).toBe(true)
      await lib.deleteFile(placed)
    }
  })

  it('never lets two moves claim the same name', async () => {
    const sources = Array.from({ length: 10 }, (_, i) => join(root, `quelle${i}.txt`))
    await Promise.all(sources.map((f, i) => writeFile(f, `inhalt ${i}`)))
    const placed = await Promise.all(sources.map((f) => lib.place(f, 'Dokumente/gleich', '.txt', true)))
    expect(new Set(placed).size).toBe(10)
    const contents = await Promise.all(placed.map((rel) => readFile(lib.abs(rel), 'utf8')))
    expect(contents.sort()).toEqual(sources.map((_, i) => `inhalt ${i}`))
  })

  it('continues after a failed move', async () => {
    const src = join(root, 'in.txt')
    await writeFile(src, 'x')
    const failing = lib.place(join(root, 'fehlt.txt'), 'Dokumente/a', '.txt', true)
    const working = lib.place(src, 'Dokumente/b', '.txt', true)
    await expect(failing).rejects.toThrow('ENOENT')
    expect(await working).toBe('Dokumente/b.txt')
  })
})

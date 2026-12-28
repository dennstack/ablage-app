import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ImportResult, ScanCapabilities, ScanDevice, ScanOptions, ScanPage } from '@shared/types'
import { EsclClient, normalizeEsclUrl } from './escl'
import { discoverEscl } from './mdns'
import { jpegsToPdf, type PdfPage } from './pdf'
import { listWia, scanWia, wiaAvailable } from './wia'

const WIA_CAPS: ScanCapabilities = { platen: true, adf: true, duplex: true, color: true, gray: true, resolutions: [150, 200, 300, 600] }

export interface ScanServiceDeps {
  saved: () => ScanDevice | null
  importFile: (path: string) => Promise<ImportResult>
  appendPdf: (documentId: string, pdf: Buffer) => Promise<void>
  onProgress: (pages: number) => void
  /** Small data URL for the dialog; injected to keep Electron out of tests. */
  preview: (jpeg: Buffer) => string
}

interface PendingPage extends PdfPage, ScanPage {}

export class ScanService {
  private busy = false
  /** Pages of the document being assembled; survives closing the dialog. */
  private pending: PendingPage[] = []

  constructor(private d: ScanServiceDeps) {}

  async devices(): Promise<ScanDevice[]> {
    const [escl, wia] = await Promise.all([
      discoverEscl().catch((err) => {
        console.warn('eSCL discovery failed:', err)
        return []
      }),
      listWia().catch((err) => {
        console.warn('WIA listing failed:', err)
        return []
      })
    ])
    const list: ScanDevice[] = [
      ...escl.map((s) => ({ id: `escl:${s.url}`, name: s.name, kind: 'escl' as const })),
      ...wia.map((w) => ({ id: `wia:${w.id}`, name: `${w.name} (WIA)`, kind: 'wia' as const }))
    ]
    const saved = this.d.saved()
    if (saved && !list.some((x) => x.id === saved.id) && (saved.kind === 'escl' || wiaAvailable)) list.push(saved)
    return list
  }

  /** Checks a manually entered address and returns it as a device. */
  async probe(address: string): Promise<ScanDevice> {
    const url = normalizeEsclUrl(address)
    const caps = await new EsclClient(url).capabilities().catch((err: Error) => {
      throw new Error(`Unter ${url} antwortet kein eSCL-Scanner: ${err.message}`)
    })
    return { id: `escl:${url}`, name: caps.makeAndModel ?? new URL(url).host, kind: 'escl' }
  }

  async capabilities(device: ScanDevice): Promise<ScanCapabilities> {
    if (device.kind === 'wia') return WIA_CAPS
    const { platen, adf, duplex, color, gray, resolutions } = await new EsclClient(target(device)).capabilities()
    return { platen, adf, duplex, color, gray, resolutions: resolutions.length ? resolutions : [300] }
  }

  pages(): ScanPage[] {
    return this.pending.map(({ id, preview }) => ({ id, preview }))
  }

  async acquire(device: ScanDevice, opts: ScanOptions): Promise<ScanPage[]> {
    const jpegs = await this.exclusive(() => {
      const offset = this.pending.length
      const onPage = (n: number): void => this.d.onProgress(offset + n)
      return device.kind === 'wia'
        ? scanWia(target(device), opts, onPage)
        : new EsclClient(target(device)).scan(opts, onPage)
    })
    for (const jpeg of jpegs) this.pending.push({ id: randomUUID(), jpeg, dpi: opts.resolution, preview: this.d.preview(jpeg) })
    return this.pages()
  }

  removePage(id: string): ScanPage[] {
    this.pending = this.pending.filter((p) => p.id !== id)
    return this.pages()
  }

  movePage(id: string, delta: number): ScanPage[] {
    const from = this.pending.findIndex((p) => p.id === id)
    const to = from + delta
    if (from >= 0 && to >= 0 && to < this.pending.length) {
      const [page] = this.pending.splice(from, 1)
      this.pending.splice(to, 0, page!)
    }
    return this.pages()
  }

  discard(): void {
    if (!this.busy) this.pending = []
  }

  finish(appendTo?: string): Promise<ImportResult> {
    return this.exclusive(async () => {
      if (!this.pending.length) throw new Error('Keine Seiten gescannt')
      if (appendTo) {
        await this.d.appendPdf(appendTo, jpegsToPdf(this.pending))
        this.pending = []
        return { file: 'Scan', status: 'queued', id: appendTo }
      }
      const dir = await mkdtemp(join(tmpdir(), 'ablage-scan-'))
      try {
        const file = join(dir, `Scan ${stamp(new Date())}.pdf`)
        await writeFile(file, jpegsToPdf(this.pending))
        const result = await this.d.importFile(file)
        if (result.status !== 'error') this.pending = []
        return result
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    })
  }

  private async exclusive<T>(fn: () => Promise<T>): Promise<T> {
    if (this.busy) throw new Error('Es läuft bereits ein Scan')
    this.busy = true
    try {
      return await fn()
    } finally {
      this.busy = false
    }
  }
}

function target(device: ScanDevice): string {
  return device.id.slice(device.id.indexOf(':') + 1)
}

function stamp(d: Date): string {
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`
}

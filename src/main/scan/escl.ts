import type { ScanCapabilities, ScanOptions } from '@shared/types'
import { request, type HttpResponse } from './http'

const NS_SCAN = 'http://schemas.hp.com/imaging/escl/2011/05/03'
const NS_PWG = 'http://www.pwg.org/schemas/2010/12/sm'
/** A4 in eSCL's default unit (1/300 inch). */
const A4 = { width: 2480, height: 3508 }
const PAGE_TIMEOUT_MS = 180_000
const BUSY_RETRIES = 60
const BUSY_DELAY_MS = 1000

export interface EsclCapabilities extends ScanCapabilities {
  makeAndModel: string | null
  version: string
  maxWidth: number
  maxHeight: number
}

/** Inner texts of all elements named `name`, ignoring namespace prefixes. */
export function xmlAll(xml: string, name: string): string[] {
  const re = new RegExp(`<(?:[\\w-]+:)?${name}\\b[^>]*>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>`, 'g')
  return [...xml.matchAll(re)].map((m) => m[1]!.trim())
}

export function xmlFirst(xml: string, name: string): string | null {
  return xmlAll(xml, name)[0] ?? null
}

export function parseCapabilities(xml: string): EsclCapabilities {
  const platen = xmlFirst(xml, 'Platen')
  const adf = xmlFirst(xml, 'Adf')
  const sections = [platen, adf].filter((s): s is string => s !== null)
  const modes = new Set(sections.flatMap((s) => xmlAll(s, 'ColorMode')))
  const resolutions = new Set(
    sections.flatMap((s) => xmlAll(s, 'XResolution').map(Number)).filter((r) => Number.isFinite(r) && r > 0)
  )
  for (const s of sections) {
    for (const range of xmlAll(s, 'ResolutionRange')) {
      const min = Number(xmlFirst(range, 'Min'))
      const max = Number(xmlFirst(range, 'Max'))
      for (const r of [150, 200, 300, 600]) if (r >= min && r <= max) resolutions.add(r)
    }
  }
  const maxOf = (tag: string): number => Math.max(0, ...sections.flatMap((s) => xmlAll(s, tag).map(Number)).filter(Number.isFinite))
  return {
    makeAndModel: xmlFirst(xml, 'MakeAndModel'),
    version: xmlFirst(xml, 'Version') ?? '2.0',
    platen: platen !== null,
    adf: adf !== null,
    duplex: adf !== null && xmlFirst(adf, 'AdfDuplexInputCaps') !== null,
    color: modes.has('RGB24') || modes.size === 0,
    gray: modes.has('Grayscale8'),
    resolutions: [...resolutions].sort((a, b) => a - b),
    maxWidth: maxOf('MaxWidth') || A4.width,
    maxHeight: maxOf('MaxHeight') || A4.height
  }
}

export function scanSettingsXml(caps: EsclCapabilities, opts: ScanOptions): string {
  const feeder = opts.source === 'adf'
  const width = Math.min(A4.width, caps.maxWidth)
  const height = Math.min(A4.height, caps.maxHeight)
  return `<?xml version="1.0" encoding="UTF-8"?>
<scan:ScanSettings xmlns:scan="${NS_SCAN}" xmlns:pwg="${NS_PWG}">
  <pwg:Version>${caps.version}</pwg:Version>
  <scan:Intent>Document</scan:Intent>
  <pwg:ScanRegions>
    <pwg:ScanRegion>
      <pwg:ContentRegionUnits>escl:ThreeHundredthsOfInches</pwg:ContentRegionUnits>
      <pwg:XOffset>0</pwg:XOffset>
      <pwg:YOffset>0</pwg:YOffset>
      <pwg:Width>${width}</pwg:Width>
      <pwg:Height>${height}</pwg:Height>
    </pwg:ScanRegion>
  </pwg:ScanRegions>
  <pwg:InputSource>${feeder ? 'Feeder' : 'Platen'}</pwg:InputSource>
  ${feeder && opts.duplex && caps.duplex ? '<scan:Duplex>true</scan:Duplex>' : ''}
  <scan:ColorMode>${opts.color === 'gray' && caps.gray ? 'Grayscale8' : 'RGB24'}</scan:ColorMode>
  <scan:XResolution>${opts.resolution}</scan:XResolution>
  <scan:YResolution>${opts.resolution}</scan:YResolution>
  <pwg:DocumentFormat>image/jpeg</pwg:DocumentFormat>
  <scan:DocumentFormatExt>image/jpeg</scan:DocumentFormatExt>
</scan:ScanSettings>`
}

/** Accepts `192.168.1.20`, `drucker.local:8080` or a full eSCL URL. */
export function normalizeEsclUrl(address: string): string {
  const raw = address.trim()
  if (!raw) throw new Error('Adresse fehlt')
  const url = new URL(/^https?:\/\//i.test(raw) ? raw : `http://${raw}`)
  if (url.pathname === '/' || url.pathname === '') url.pathname = '/eSCL'
  return url.href.replace(/\/+$/, '')
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

function fail(what: string, res: HttpResponse): never {
  throw new Error(`${what} fehlgeschlagen (HTTP ${res.status})`)
}

export class EsclClient {
  constructor(readonly base: string) {}

  async capabilities(): Promise<EsclCapabilities> {
    const res = await request(`${this.base}/ScannerCapabilities`, { timeoutMs: 5000 })
    if (res.status !== 200) fail('Abfrage der Scanner-Fähigkeiten', res)
    return parseCapabilities(res.body.toString('utf8'))
  }

  async status(): Promise<{ state: string | null; adf: string | null }> {
    const res = await request(`${this.base}/ScannerStatus`, { timeoutMs: 5000 })
    if (res.status !== 200) return { state: null, adf: null }
    const xml = res.body.toString('utf8')
    return { state: xmlFirst(xml, 'State'), adf: xmlFirst(xml, 'AdfState') }
  }

  /** Scans all pages; JPEG buffers in page order. */
  async scan(opts: ScanOptions, onPage: (pages: number) => void): Promise<Buffer[]> {
    const caps = await this.capabilities()
    const status = await this.status()
    if (status.state === 'Processing') throw new Error('Der Scanner ist gerade beschäftigt')
    if (opts.source === 'adf' && status.adf === 'ScannerAdfEmpty') throw new Error('Kein Papier im Einzug')

    const res = await request(`${this.base}/ScanJobs`, {
      method: 'POST',
      body: scanSettingsXml(caps, opts),
      headers: { 'Content-Type': 'text/xml' },
      timeoutMs: 30_000
    })
    if (res.status === 409 || res.status === 503) throw new Error('Der Scanner ist nicht bereit (Papier eingelegt? Klappe geschlossen?)')
    if (res.status !== 201) fail('Scan-Auftrag', res)
    const location = res.headers.location
    if (!location) throw new Error('Scanner hat keinen Auftrag zurückgegeben')
    const job = new URL(location, `${this.base}/`).href.replace(/\/+$/, '')

    const pages: Buffer[] = []
    try {
      for (;;) {
        const page = await this.nextDocument(job, pages.length > 0)
        if (!page) break
        pages.push(page)
        onPage(pages.length)
        if (opts.source === 'platen') break
      }
    } catch (err) {
      await request(job, { method: 'DELETE', timeoutMs: 5000 }).catch(() => undefined)
      throw err
    }
    if (!pages.length) throw new Error(opts.source === 'adf' ? 'Kein Papier im Einzug' : 'Der Scanner hat keine Seite geliefert')
    return pages
  }

  /** null once the job has no further pages. */
  /** `more`: pages were delivered already, so a conflict or server error means the feeder ran empty. */
  private async nextDocument(job: string, more: boolean): Promise<Buffer | null> {
    for (let attempt = 0; attempt < BUSY_RETRIES; attempt++) {
      const res = await request(`${job}/NextDocument`, { timeoutMs: PAGE_TIMEOUT_MS })
      if (res.status === 200) return res.body
      if (res.status === 404 || res.status === 410) return null
      if (more && (res.status === 409 || res.status >= 500) && res.status !== 503) {
        console.warn(`eSCL: NextDocument answered ${res.status} after ${job}; treating as end of feeder`)
        return null
      }
      if (res.status !== 503) fail('Seitenabruf', res)
      await sleep(BUSY_DELAY_MS)
    }
    throw new Error('Der Scanner antwortet nicht mehr')
  }
}

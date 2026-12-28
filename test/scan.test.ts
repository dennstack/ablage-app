import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { EsclClient, normalizeEsclUrl, parseCapabilities, scanSettingsXml } from '../src/main/scan/escl'
import { buildQuery, collectServices, parseMessage } from '../src/main/scan/mdns'
import { jpegInfo, jpegsToPdf } from '../src/main/scan/pdf'
import { ScanService } from '../src/main/scan/scanner'
import { cleanStderr } from '../src/main/scan/wia'
import { readFileSync } from 'node:fs'
import type { ImportResult } from '@shared/types'

const CAPS = `<?xml version="1.0" encoding="UTF-8"?>
<scan:ScannerCapabilities xmlns:scan="http://schemas.hp.com/imaging/escl/2011/05/03" xmlns:pwg="http://www.pwg.org/schemas/2010/12/sm">
  <pwg:Version>2.63</pwg:Version>
  <pwg:MakeAndModel>Brother MFC-L2710DW</pwg:MakeAndModel>
  <scan:Platen><scan:PlatenInputCaps>
    <scan:MaxWidth>2550</scan:MaxWidth><scan:MaxHeight>3508</scan:MaxHeight>
    <scan:SettingProfiles><scan:SettingProfile>
      <scan:ColorModes><scan:ColorMode>RGB24</scan:ColorMode><scan:ColorMode>Grayscale8</scan:ColorMode></scan:ColorModes>
      <scan:SupportedResolutions><scan:DiscreteResolutions>
        <scan:DiscreteResolution><scan:XResolution>300</scan:XResolution><scan:YResolution>300</scan:YResolution></scan:DiscreteResolution>
        <scan:DiscreteResolution><scan:XResolution>150</scan:XResolution><scan:YResolution>150</scan:YResolution></scan:DiscreteResolution>
      </scan:DiscreteResolutions></scan:SupportedResolutions>
    </scan:SettingProfile></scan:SettingProfiles>
  </scan:PlatenInputCaps></scan:Platen>
  <scan:Adf><scan:AdfSimplexInputCaps><scan:MaxWidth>2550</scan:MaxWidth></scan:AdfSimplexInputCaps></scan:Adf>
</scan:ScannerCapabilities>`

/** Header-only JPEG: SOI, JFIF APP0 (300 dpi), SOF0. */
function fakeJpeg(width: number, height: number, components = 3): Buffer {
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x01, 0x2c, 0x01, 0x2c, 0x00, 0x00])
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, components, ...Array(9).fill(0)])
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof, Buffer.from([0xff, 0xd9])])
}

describe('eSCL', () => {
  it('parses capabilities', () => {
    const caps = parseCapabilities(CAPS)
    expect(caps).toMatchObject({
      makeAndModel: 'Brother MFC-L2710DW',
      version: '2.63',
      platen: true,
      adf: true,
      duplex: false,
      color: true,
      gray: true,
      resolutions: [150, 300],
      maxWidth: 2550
    })
  })

  it('builds scan settings clipped to A4', () => {
    const xml = scanSettingsXml(parseCapabilities(CAPS), { source: 'adf', duplex: true, color: 'gray', resolution: 300 })
    expect(xml).toContain('<pwg:InputSource>Feeder</pwg:InputSource>')
    expect(xml).toContain('<pwg:Width>2480</pwg:Width>')
    expect(xml).toContain('<scan:ColorMode>Grayscale8</scan:ColorMode>')
    expect(xml).not.toContain('Duplex')
  })

  it('normalizes addresses', () => {
    expect(normalizeEsclUrl('192.168.1.20')).toBe('http://192.168.1.20/eSCL')
    expect(normalizeEsclUrl('https://drucker.local:8443/eSCL/')).toBe('https://drucker.local:8443/eSCL')
    expect(() => normalizeEsclUrl(' ')).toThrow()
  })

  describe('client', () => {
    let server: http.Server | null = null
    afterEach(() => server?.close())

    it('fetches all feeder pages and retries while busy', async () => {
      const pages = [fakeJpeg(10, 20), fakeJpeg(30, 40)]
      let busy = true
      let posted = ''
      server = http.createServer((req, res) => {
        if (req.url === '/eSCL/ScannerCapabilities') return res.end(CAPS)
        if (req.url === '/eSCL/ScannerStatus') return res.end('<scan:State>Idle</scan:State><scan:AdfState>ScannerAdfLoaded</scan:AdfState>')
        if (req.url === '/eSCL/ScanJobs' && req.method === 'POST') {
          req.on('data', (c) => (posted += c))
          req.on('end', () => res.writeHead(201, { Location: '/eSCL/ScanJobs/7' }).end())
          return
        }
        if (req.url === '/eSCL/ScanJobs/7/NextDocument') {
          if (busy) {
            busy = false
            return res.writeHead(503).end()
          }
          const page = pages.shift()
          return page ? res.end(page) : res.writeHead(404).end()
        }
        res.writeHead(500).end()
      })
      await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r))
      const { port } = server.address() as AddressInfo
      const progress: number[] = []
      const result = await new EsclClient(`http://127.0.0.1:${port}/eSCL`).scan(
        { source: 'adf', duplex: false, color: 'color', resolution: 300 },
        (n) => progress.push(n)
      )
      expect(result.map((b) => jpegInfo(b).width)).toEqual([10, 30])
      expect(progress).toEqual([1, 2])
      expect(posted).toContain('<scan:XResolution>300</scan:XResolution>')
    })

    it('rejects an empty feeder before starting a job', async () => {
      server = http.createServer((req, res) => {
        if (req.url === '/eSCL/ScannerCapabilities') return res.end(CAPS)
        if (req.url === '/eSCL/ScannerStatus') return res.end('<scan:State>Idle</scan:State><scan:AdfState>ScannerAdfEmpty</scan:AdfState>')
        res.writeHead(500).end()
      })
      await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r))
      const { port } = server.address() as AddressInfo
      await expect(
        new EsclClient(`http://127.0.0.1:${port}/eSCL`).scan({ source: 'adf', duplex: false, color: 'color', resolution: 300 }, () => {})
      ).rejects.toThrow('Kein Papier im Einzug')
    })
  })
})

describe('mDNS', () => {
  function name(n: string): Buffer {
    return Buffer.concat([...n.split('.').map((l) => Buffer.concat([Buffer.from([l.length]), Buffer.from(l)])), Buffer.from([0])])
  }
  function rr(owner: string, type: number, rdata: Buffer): Buffer {
    const head = Buffer.alloc(10)
    head.writeUInt16BE(type, 0)
    head.writeUInt16BE(1, 2)
    head.writeUInt32BE(120, 4)
    head.writeUInt16BE(rdata.length, 8)
    return Buffer.concat([name(owner), head, rdata])
  }
  function txt(entries: string[]): Buffer {
    return Buffer.concat(entries.map((e) => Buffer.concat([Buffer.from([e.length]), Buffer.from(e)])))
  }
  function srv(port: number, target: string): Buffer {
    const b = Buffer.alloc(6)
    b.writeUInt16BE(port, 4)
    return Buffer.concat([b, name(target)])
  }
  function response(records: Buffer[]): Buffer {
    const header = Buffer.alloc(12)
    header.writeUInt16BE(0x8400, 2)
    header.writeUInt16BE(records.length, 6)
    return Buffer.concat([header, ...records])
  }

  it('builds a PTR query', () => {
    const q = buildQuery(['_uscan._tcp.local'])
    expect(q.readUInt16BE(4)).toBe(1)
    expect(q.subarray(12).toString('latin1')).toContain('_uscan')
  })

  it('resolves services and prefers plain HTTP', () => {
    const inst = 'Brother MFC._uscan._tcp.local'
    const secure = 'Brother MFC._uscans._tcp.local'
    const msg = response([
      rr('_uscan._tcp.local', 12, name(inst)),
      rr('_uscans._tcp.local', 12, name(secure)),
      rr(inst, 33, srv(80, 'brother.local')),
      rr(secure, 33, srv(443, 'brother.local')),
      rr(inst, 16, txt(['rs=eSCL', 'ty=Brother MFC-L2710DW', 'UUID=ABC'])),
      rr(secure, 16, txt(['rs=eSCL', 'ty=Brother MFC-L2710DW', 'UUID=abc'])),
      rr('brother.local', 1, Buffer.from([192, 168, 1, 20]))
    ])
    expect(collectServices(parseMessage(msg))).toEqual([
      { name: 'Brother MFC-L2710DW', url: 'http://192.168.1.20:80/eSCL', uuid: 'abc' }
    ])
  })
})

describe('PDF', () => {
  it('reads JPEG dimensions', () => {
    expect(jpegInfo(fakeJpeg(2480, 3508, 1))).toEqual({ width: 2480, height: 3508, components: 1, dpi: 300 })
  })

  it('writes one page per image with a valid xref', () => {
    const pdf = jpegsToPdf([fakeJpeg(2480, 3508), fakeJpeg(2480, 3508, 1)].map((jpeg) => ({ jpeg, dpi: 300 })))
    const text = pdf.toString('latin1')
    expect(text).toContain('/Count 2')
    expect(text).toContain('/MediaBox [0 0 595.20 841.92]')
    expect(text).toContain('/DeviceGray')
    const xref = Number(/startxref\n(\d+)/.exec(text)![1])
    expect(text.slice(xref, xref + 4)).toBe('xref')
    const offsets = [...text.slice(xref).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]))
    offsets.forEach((off, i) => expect(text.slice(off)).toMatch(new RegExp(`^${i + 1} 0 obj`)))
  })
})

describe('ScanService', () => {
  let server: http.Server | null = null
  afterEach(() => server?.close())

  it('collects platen scans into one PDF', async () => {
    let width = 0
    server = http.createServer((req, res) => {
      if (req.url === '/eSCL/ScannerCapabilities') return res.end(CAPS)
      if (req.url === '/eSCL/ScannerStatus') return res.end('<scan:State>Idle</scan:State>')
      if (req.url === '/eSCL/ScanJobs') return res.writeHead(201, { Location: '/eSCL/ScanJobs/1' }).end()
      if (req.url === '/eSCL/ScanJobs/1/NextDocument') return res.end(fakeJpeg(++width * 100, 1000))
      res.writeHead(500).end()
    })
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r))
    const { port } = server.address() as AddressInfo
    let pdf = ''
    let result: ImportResult = { file: 'x', status: 'error', error: 'kaputt' }
    const service = new ScanService({
      saved: () => null,
      importFile: async (path) => {
        pdf = readFileSync(path, 'latin1')
        return result
      },
      appendPdf: async () => {},
      onProgress: () => {},
      preview: () => 'data:'
    })
    const device = { id: `escl:http://127.0.0.1:${port}/eSCL`, name: 'Fake', kind: 'escl' as const }
    const opts = { source: 'platen' as const, duplex: false, color: 'color' as const, resolution: 300 }

    await service.acquire(device, opts)
    await service.acquire(device, opts)
    const pages = await service.acquire(device, opts)
    expect(pages).toHaveLength(3)
    service.removePage(pages[1]!.id)
    expect(service.movePage(pages[2]!.id, -1).map((p) => p.id)).toEqual([pages[2]!.id, pages[0]!.id])

    await service.finish()
    expect(service.pages()).toHaveLength(2)

    result = { file: 'x', status: 'queued', id: '1' }
    await service.finish()
    expect(pdf).toContain('/Count 2')
    expect([...pdf.matchAll(/\/Width (\d+)/g)].map((m) => m[1])).toEqual(['300', '100'])
    expect(service.pages()).toHaveLength(0)
    await expect(service.finish()).rejects.toThrow('Keine Seiten')
  })
})

describe('WIA', () => {
  it('strips CLIXML progress records from stderr', () => {
    const raw =
      '#< CLIXML\r\n<Objs Version="1.1.0.1" xmlns="http://schemas.microsoft.com/powershell/2004/04"><Obj S="progress" RefId="0"><TN RefId="0"><T>System.Management.Automation.PSCustomObject</T></TN><MS><I64 N="SourceId">1</I64></MS></Obj>' +
      '<S S="Error">Die angegebene Umwandlung ist ung&#252;ltig. (0x80004002)_x000D__x000A_</S></Objs>'
    expect(cleanStderr(raw)).toBe('Die angegebene Umwandlung ist ungültig. (0x80004002)')
    expect(cleanStderr(' plain message \n')).toBe('plain message')
  })
})

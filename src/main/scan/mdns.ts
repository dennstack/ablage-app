import dgram from 'node:dgram'
import { networkInterfaces } from 'node:os'

const MDNS_ADDR = '224.0.0.251'
const MDNS_PORT = 5353
const TYPE = { A: 1, PTR: 12, TXT: 16, SRV: 33 } as const
export const ESCL_SERVICES = ['_uscan._tcp.local', '_uscans._tcp.local']

export interface DnsRecord {
  name: string
  type: number
  data: string | Buffer | { port: number; target: string } | Record<string, string>
}

export interface EsclService {
  name: string
  url: string
  uuid: string | null
}

function encodeName(name: string): Buffer {
  const parts = name.split('.').filter(Boolean).map((label) => {
    const b = Buffer.from(label, 'utf8')
    return Buffer.concat([Buffer.from([b.length]), b])
  })
  return Buffer.concat([...parts, Buffer.from([0])])
}

export function buildQuery(names: string[]): Buffer {
  const header = Buffer.alloc(12)
  header.writeUInt16BE(names.length, 4)
  const questions = names.map((n) => {
    const tail = Buffer.alloc(4)
    tail.writeUInt16BE(TYPE.PTR, 0)
    tail.writeUInt16BE(1, 2)
    return Buffer.concat([encodeName(n), tail])
  })
  return Buffer.concat([header, ...questions])
}

function readName(buf: Buffer, offset: number): [string, number] {
  const labels: string[] = []
  let pos = offset
  let end = -1
  for (let jumps = 0; jumps < 32; ) {
    const len = buf[pos]
    if (len === undefined) throw new Error('truncated name')
    if (len === 0) {
      pos++
      break
    }
    if ((len & 0xc0) === 0xc0) {
      if (end < 0) end = pos + 2
      pos = buf.readUInt16BE(pos) & 0x3fff
      jumps++
      continue
    }
    labels.push(buf.toString('utf8', pos + 1, pos + 1 + len))
    pos += 1 + len
  }
  return [labels.join('.'), end < 0 ? pos : end]
}

function parseTxt(buf: Buffer): Record<string, string> {
  const out: Record<string, string> = {}
  for (let pos = 0; pos < buf.length; ) {
    const len = buf[pos]!
    const entry = buf.toString('utf8', pos + 1, pos + 1 + len)
    const eq = entry.indexOf('=')
    if (eq > 0) out[entry.slice(0, eq).toLowerCase()] = entry.slice(eq + 1)
    pos += 1 + len
  }
  return out
}

/** Answer, authority and additional records of a DNS message. */
export function parseMessage(buf: Buffer): DnsRecord[] {
  const qd = buf.readUInt16BE(4)
  const total = buf.readUInt16BE(6) + buf.readUInt16BE(8) + buf.readUInt16BE(10)
  let pos = 12
  for (let i = 0; i < qd; i++) pos = readName(buf, pos)[1] + 4
  const records: DnsRecord[] = []
  for (let i = 0; i < total; i++) {
    const [name, next] = readName(buf, pos)
    const type = buf.readUInt16BE(next)
    const len = buf.readUInt16BE(next + 8)
    const start = next + 10
    const rdata = buf.subarray(start, start + len)
    let data: DnsRecord['data'] = rdata
    if (type === TYPE.PTR) data = readName(buf, start)[0]
    else if (type === TYPE.A && len === 4) data = [...rdata].join('.')
    else if (type === TYPE.SRV) data = { port: buf.readUInt16BE(start + 4), target: readName(buf, start + 6)[0] }
    else if (type === TYPE.TXT) data = parseTxt(rdata)
    records.push({ name, type, data })
    pos = start + len
  }
  return records
}

/** Turns collected records into one entry per scanner; plain HTTP wins over HTTPS. */
export function collectServices(records: DnsRecord[]): EsclService[] {
  const lower = (s: string): string => s.toLowerCase()
  const srv = new Map<string, { port: number; target: string }>()
  const txt = new Map<string, Record<string, string>>()
  const addr = new Map<string, string>()
  const instances: { instance: string; secure: boolean }[] = []
  for (const r of records) {
    if (r.type === TYPE.PTR && typeof r.data === 'string') {
      const service = ESCL_SERVICES.find((s) => lower(r.name) === s)
      if (service) instances.push({ instance: r.data, secure: service.startsWith('_uscans') })
    } else if (r.type === TYPE.SRV) srv.set(lower(r.name), r.data as { port: number; target: string })
    else if (r.type === TYPE.TXT) txt.set(lower(r.name), r.data as Record<string, string>)
    else if (r.type === TYPE.A && typeof r.data === 'string') addr.set(lower(r.name), r.data)
  }

  const byKey = new Map<string, EsclService & { secure: boolean }>()
  for (const { instance, secure } of instances) {
    const s = srv.get(lower(instance))
    if (!s) continue
    const t = txt.get(lower(instance)) ?? {}
    const host = addr.get(lower(s.target)) ?? s.target
    const path = (t['rs'] ?? 'eSCL').replace(/^\/+|\/+$/g, '')
    const url = `${secure ? 'https' : 'http'}://${host}:${s.port}/${path}`.replace(/\/+$/, '')
    const name = t['ty'] || instance.split('._')[0] || host
    const uuid = t['uuid']?.toLowerCase() ?? null
    const key = uuid ?? host
    const prev = byKey.get(key)
    if (!prev || (prev.secure && !secure)) byKey.set(key, { name, url, uuid, secure })
  }
  return [...byKey.values()].map(({ name, url, uuid }) => ({ name, url, uuid }))
}

/**
 * Sends a legacy-unicast query (source port ≠ 5353) on every IPv4 interface,
 * so responders answer directly and port 5353 stays free for the OS.
 */
export async function discoverEscl(timeoutMs = 2500): Promise<EsclService[]> {
  const addrs = Object.values(networkInterfaces())
    .flat()
    .filter((i): i is NonNullable<typeof i> => !!i && i.family === 'IPv4' && !i.internal)
    .map((i) => i.address)
  const records: DnsRecord[] = []
  const query = buildQuery(ESCL_SERVICES)

  const sockets = await Promise.all(
    addrs.map(
      (address) =>
        new Promise<dgram.Socket | null>((resolve) => {
          const sock = dgram.createSocket({ type: 'udp4' })
          sock.on('error', () => {
            closeQuietly(sock)
            resolve(null)
          })
          sock.on('message', (msg) => {
            try {
              records.push(...parseMessage(msg))
            } catch {
              // malformed packet from some other device
            }
          })
          sock.bind(0, address, () => {
            try {
              sock.setMulticastInterface(address)
              sock.send(query, MDNS_PORT, MDNS_ADDR)
              resolve(sock)
            } catch {
              closeQuietly(sock)
              resolve(null)
            }
          })
        })
    )
  )
  await new Promise((r) => setTimeout(r, timeoutMs))
  for (const s of sockets) closeQuietly(s)
  return collectServices(records)
}

function closeQuietly(sock: dgram.Socket | null): void {
  try {
    sock?.close()
  } catch {
    // already closed
  }
}

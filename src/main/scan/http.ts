import http from 'node:http'
import https from 'node:https'

export interface HttpResponse {
  status: number
  headers: http.IncomingHttpHeaders
  body: Buffer
}

export interface HttpOptions {
  method?: string
  body?: string
  headers?: Record<string, string>
  timeoutMs?: number
}

/**
 * Minimal client for LAN scanners. TLS verification is off because scanners
 * only ship self-signed certificates; this is no weaker than the plain HTTP
 * that discovery prefers.
 */
export function request(url: string, opts: HttpOptions = {}): Promise<HttpResponse> {
  const u = new URL(url)
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return Promise.reject(new Error(`Ungültige Adresse: ${url}`))
  const lib = u.protocol === 'https:' ? https : http
  const body = opts.body === undefined ? undefined : Buffer.from(opts.body, 'utf8')
  return new Promise((resolve, reject) => {
    const req = lib.request(
      u,
      {
        method: opts.method ?? 'GET',
        headers: { ...opts.headers, ...(body ? { 'Content-Length': String(body.length) } : {}) },
        timeout: opts.timeoutMs ?? 10_000,
        rejectUnauthorized: false
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }))
        res.on('error', reject)
      }
    )
    req.on('timeout', () => req.destroy(new Error(`Zeitüberschreitung bei ${u.host}`)))
    req.on('error', reject)
    req.end(body)
  })
}

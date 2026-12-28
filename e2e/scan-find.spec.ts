import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { writeFileSync } from 'node:fs'
import { expect, test, type AblageApp } from './fixtures'

const WIDTH = 1240
const HEIGHT = 1754

let ollama: Server
let ollamaUrl: string

/** Stands in for the vision model; `Sonderwort` is not on the scan. */
test.beforeAll(async () => {
  ollama = createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ message: { content: 'Stromvertrag Sonderwort' }, done_reason: 'stop' }))
    })
  })
  await new Promise<void>((resolve) => ollama.listen(0, '127.0.0.1', resolve))
  ollamaUrl = `http://127.0.0.1:${(ollama.address() as AddressInfo).port}`
})
test.afterAll(() => {
  ollama.close()
})

/** Text baseline at the given y; returns the encoded image. */
async function drawScan(app: AblageApp, lines: { text: string; y: number }[], type: string): Promise<Buffer> {
  const url = await app.page.evaluate(
    ([w, h, l, t]) => {
      const canvas = document.createElement('canvas')
      canvas.width = w
      canvas.height = h
      const ctx = canvas.getContext('2d')!
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, w, h)
      ctx.fillStyle = '#000'
      ctx.font = '40px sans-serif'
      for (const { text, y } of l) ctx.fillText(text, 124, y)
      return canvas.toDataURL(t, 0.95)
    },
    [WIDTH, HEIGHT, lines, type] as const
  )
  return Buffer.from(url.split(',')[1], 'base64')
}

function scanPdf(jpegs: Buffer[]): Buffer {
  const objects: Buffer[] = [Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'), Buffer.alloc(0)]
  const kids: string[] = []
  const draw = 'q 595 0 0 842 0 0 cm /Im Do Q'
  for (const jpeg of jpegs) {
    objects.push(
      Buffer.concat([
        Buffer.from(
          `<< /Type /XObject /Subtype /Image /Width ${WIDTH} /Height ${HEIGHT} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`
        ),
        jpeg,
        Buffer.from('\nendstream')
      ])
    )
    const image = objects.length
    objects.push(Buffer.from(`<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`))
    objects.push(
      Buffer.from(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im ${image} 0 R >> >> /Contents ${image + 1} 0 R >>`
      )
    )
    kids.push(`${objects.length} 0 R`)
  }
  objects[1] = Buffer.from(`<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${kids.length} >>`)
  const parts: Buffer[] = [Buffer.from('%PDF-1.4\n')]
  const offsets: number[] = []
  const size = (): number => parts.reduce((n, p) => n + p.length, 0)
  objects.forEach((o, i) => {
    offsets.push(size())
    parts.push(Buffer.from(`${i + 1} 0 obj\n`), o, Buffer.from('\nendobj\n'))
  })
  const xref = size()
  parts.push(
    Buffer.from(
      `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}` +
        `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
    )
  )
  return Buffer.concat(parts)
}

async function open(app: AblageApp, file: string, data: Buffer): Promise<void> {
  writeFileSync(file, data)
  await app.invoke('settings:update', { ollamaUrl })
  const [result] = await app.invoke('documents:importPaths', [file])
  await expect.poll(async () => (await app.invoke('dashboard:get')).counts.pending).toBe(0)
  expect((await app.invoke('documents:get', result.id)).ocr_source).toBe('ollama-vision')
  await app.page.evaluate((h) => {
    location.hash = h
  }, `#/documents/${result.id}`)
  await app.page.getByTitle('Im Dokument suchen (Strg+F)').click()
}

test('hits are marked at their position in an image', async ({ app }, testInfo) => {
  const { page } = app
  const lines = [
    { text: 'Ihr Stromvertrag wurde verlängert', y: 300 },
    { text: 'Rechnung über den Stromvertrag', y: 1400 }
  ]
  await open(app, testInfo.outputPath('scan.png'), await drawScan(app, lines, 'image/png'))
  const status = page.getByRole('search').getByRole('status')
  const current = page.locator('[data-hit="current"]')

  await page.getByLabel('Suchtext').fill('stromvertrag')
  await expect(current).toHaveCount(1, { timeout: 30_000 })
  await expect(status).toHaveText('1 / 2')
  const image = (await page.locator('img[alt="scan"]').boundingBox())!
  const top = async (): Promise<number> => ((await current.boundingBox())!.y - (await page.locator('img[alt="scan"]').boundingBox())!.y) / image.height
  expect(Math.abs((await top()) - 268 / HEIGHT)).toBeLessThan(0.01)
  await page.screenshot({ path: testInfo.outputPath('image.png') })

  await page.keyboard.press('Enter')
  await expect(status).toHaveText('2 / 2')
  expect(Math.abs((await top()) - 1368 / HEIGHT)).toBeLessThan(0.01)
  await expect(current).toBeInViewport()

  await page.getByLabel('Suchtext').fill('sonderwort')
  await expect(page.getByText('Nicht im Scan gefunden')).toBeVisible()
  await expect(status).toHaveText('1 / 1')
  await expect(page.locator('mark')).toHaveText('Sonderwort')
  await expect(page.locator('[data-hit]')).toHaveCount(0)
})

test('hits are marked on the pages of a scanned PDF and survive zooming', async ({ app }, testInfo) => {
  const { page } = app
  const blank = await drawScan(app, [{ text: 'Leere Seite', y: 300 }], 'image/jpeg')
  const hit = await drawScan(app, [{ text: 'Der Stromvertrag endet', y: 900 }], 'image/jpeg')
  // enough pages for pdf.js to evict the first one from its buffer
  await open(app, testInfo.outputPath('scan.pdf'), scanPdf([hit, ...Array<Buffer>(12).fill(blank), hit]))
  const status = page.getByRole('search').getByRole('status')
  const on = (n: number) => page.locator(`.page[data-page-number="${n}"] [data-hit="current"]`)

  await page.getByLabel('Suchtext').fill('stromvertrag')
  await expect(on(1)).toBeInViewport({ timeout: 45_000 })
  await expect(status).toHaveText('1 / 2')
  await page.screenshot({ path: testInfo.outputPath('pdf.png') })

  await page.keyboard.press('Enter')
  await expect(on(14)).toBeInViewport()
  await page.getByTitle('Vergrößern').click()
  await page.waitForTimeout(1000)
  await expect(on(14)).toHaveCount(1)
  const box = (await on(14).boundingBox())!
  const sheet = (await page.locator('.page[data-page-number="14"]').boundingBox())!
  expect(Math.abs((box.y - sheet.y) / sheet.height - 868 / HEIGHT)).toBeLessThan(0.01)

  await page.getByLabel('Suchtext').press('Escape')
  await expect(page.locator('[data-hit]')).toHaveCount(0)
  await page.getByTitle('Im Dokument suchen (Strg+F)').click()
  await page.getByRole('button', { name: 'Vorheriger Treffer' }).click()
  await expect(on(1).or(on(14))).toBeInViewport()
  await page.getByTitle('Nächster Treffer').click()
  await expect(on(1).or(on(14))).toBeInViewport()
})

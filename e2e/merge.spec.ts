import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { expect, test, type AblageApp } from './fixtures'

const TEXT = 'Dieser Vertrag besitzt eine echte Textebene mit vielen Worten. '.repeat(5)
const CAPS = `<scan:ScannerCapabilities><scan:Platen><scan:PlatenInputCaps><scan:ColorModes><scan:ColorMode>RGB24</scan:ColorMode></scan:ColorModes>
<scan:XResolution>300</scan:XResolution></scan:PlatenInputCaps></scan:Platen></scan:ScannerCapabilities>`

let server: Server
let url: string
let jpeg: Buffer
let visionCalls = 0

/** Stands in for the vision model and an eSCL scanner. */
test.beforeAll(async () => {
  let delivered = false
  server = createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      if (req.url === '/eSCL/ScannerCapabilities') return res.end(CAPS)
      if (req.url === '/eSCL/ScannerStatus') return res.end('<scan:State>Idle</scan:State>')
      if (req.url === '/eSCL/ScanJobs') {
        delivered = false
        return res.writeHead(201, { Location: '/eSCL/ScanJobs/1' }).end()
      }
      if (req.url === '/eSCL/ScanJobs/1/NextDocument') {
        if (delivered) return res.writeHead(404).end()
        delivered = true
        return res.end(jpeg)
      }
      if (req.url === '/api/chat') visionCalls++
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ message: { content: 'Scanwort' }, done_reason: 'stop' }))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
test.beforeEach(() => {
  visionCalls = 0
})
test.afterAll(() => {
  server.close()
})

async function image(app: AblageApp, type: string): Promise<Buffer> {
  const data = await app.page.evaluate((t) => {
    const canvas = document.createElement('canvas')
    canvas.width = 1240
    canvas.height = 1754
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, 1240, 1754)
    ctx.fillStyle = '#000'
    ctx.font = '40px sans-serif'
    ctx.fillText('Scanwort', 124, 300)
    return canvas.toDataURL(t)
  }, type)
  return Buffer.from(data.split(',')[1], 'base64')
}

async function textPdf(): Promise<Uint8Array> {
  const pdf = await PDFDocument.create()
  pdf.addPage([595, 842]).drawText(TEXT, { x: 40, y: 700, size: 11, maxWidth: 500, font: await pdf.embedFont(StandardFonts.Helvetica) })
  return pdf.save()
}

const idle = (app: AblageApp) => expect.poll(async () => (await app.invoke('dashboard:get')).counts.pending, { timeout: 30_000 }).toBe(0)

async function importFile(app: AblageApp, path: string, data: Uint8Array): Promise<string> {
  writeFileSync(path, data)
  const [result] = await app.invoke('documents:importPaths', [path])
  await idle(app)
  return result.id
}

async function expectMerged(app: AblageApp, id: string): Promise<void> {
  await idle(app)
  const doc = await app.invoke('documents:get', id)
  expect(doc).toMatchObject({ title: 'Mein Titel', category_id: 'vertrag', status: 'done' })
  expect(doc.ocr_text).toContain('echte Textebene')
  expect(doc.ocr_text).toContain('Scanwort')
  expect(visionCalls).toBeGreaterThan(0)
  expect((await PDFDocument.load(readFileSync(join(app.library, doc.relative_path)))).getPageCount()).toBe(2)
  await expect(app.page.locator('.page[data-page-number="2"]')).toBeAttached()
}

async function openTarget(app: AblageApp, path: string): Promise<string> {
  await app.invoke('settings:update', { ollamaUrl: url })
  const id = await importFile(app, path, await textPdf())
  expect((await app.invoke('documents:get', id)).ocr_source).toBe('pdf-text')
  await app.invoke('documents:update', id, { title: 'Mein Titel', category_id: 'vertrag' })
  await app.page.evaluate((h) => {
    location.hash = h
  }, `#/documents/${id}`)
  await app.page.getByRole('heading', { name: 'Mein Titel' }).waitFor()
  return id
}

test('merges an image into a text PDF', async ({ app }, testInfo) => {
  const { page } = app
  const other = await importFile(app, testInfo.outputPath('beleg.webp'), await image(app, 'image/webp'))
  const id = await openTarget(app, testInfo.outputPath('vertrag.pdf'))
  visionCalls = 0
  await page.locator('button:has(svg.lucide-ellipsis)').click()
  await page.getByRole('menuitem', { name: 'Mit Dokument zusammenführen' }).click()
  await page.getByRole('radio', { name: 'beleg' }).click()
  await page.screenshot({ path: testInfo.outputPath('merge.png') })
  await page.getByRole('button', { name: 'Zusammenführen' }).click()
  await expect(page.getByText('Dokumente zusammengeführt')).toBeVisible()
  await expectMerged(app, id)
  expect((await app.invoke('trash:list')).items.map((d: { id: string }) => d.id)).toEqual([other])
})

test('appends a scanned page to a document', async ({ app }, testInfo) => {
  const { page } = app
  jpeg = await image(app, 'image/jpeg')
  const id = await openTarget(app, testInfo.outputPath('vertrag.pdf'))
  const device = { id: `escl:${url}/eSCL`, name: 'Testscanner', kind: 'escl' }
  await app.invoke('scan:acquire', device, { source: 'platen', duplex: false, color: 'color', resolution: 300 })
  await page.locator('button:has(svg.lucide-ellipsis)').click()
  await page.getByRole('menuitem', { name: 'Seiten hinzuscannen' }).click()
  await page.getByRole('button', { name: 'Anhängen (1 Seite)' }).click()
  await expect(page.getByText('Seiten hinzugefügt')).toBeVisible()
  await expectMerged(app, id)
  expect(app.files()).toHaveLength(1)
})

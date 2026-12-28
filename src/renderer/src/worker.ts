import type { PDFPageProxy } from 'pdfjs-dist'
import type { WorkerPage, WorkerRequest } from '@shared/ipc'
import { loadPdf } from './lib/pdfjs'
import { recognizeWords } from './lib/tesseract'

/** Longest side for pages sent to the vision model. */
const OCR_MAX_PX = 1800
const THUMB_WIDTH = 360
/** About 250 dpi on A4; Tesseract loses small print below that. */
const WORDS_MAX_PX = 3000

async function canvasToPng(canvas: HTMLCanvasElement | OffscreenCanvas): Promise<Uint8Array> {
  const blob =
    canvas instanceof OffscreenCanvas
      ? await canvas.convertToBlob({ type: 'image/png' })
      : await new Promise<Blob>((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('toBlob failed'))), 'image/png'))
  return new Uint8Array(await blob.arrayBuffer())
}

function scaledCanvas(width: number, height: number, maxSide: number): { canvas: OffscreenCanvas; scale: number } {
  const scale = Math.min(1, maxSide / Math.max(width, height))
  return { canvas: new OffscreenCanvas(Math.round(width * scale), Math.round(height * scale)), scale }
}

async function drawPdfPage(page: PDFPageProxy, targetMaxPx: number): Promise<HTMLCanvasElement> {
  const base = page.getViewport({ scale: 1 })
  const scale = targetMaxPx / Math.max(base.width, base.height)
  const viewport = page.getViewport({ scale })
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(viewport.width)
  canvas.height = Math.round(viewport.height)
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  await page.render({ canvas, canvasContext: ctx, viewport }).promise
  return canvas
}

async function renderPdfPage(page: PDFPageProxy, targetMaxPx: number): Promise<Uint8Array> {
  return canvasToPng(await drawPdfPage(page, targetMaxPx))
}

async function handleWords(req: WorkerRequest): Promise<{ pages: WorkerPage[] }> {
  if (req.kind === 'image') {
    const bitmap = await createImageBitmap(new Blob([req.data as BlobPart]))
    const { canvas } = scaledCanvas(bitmap.width, bitmap.height, WORDS_MAX_PX)
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    bitmap.close()
    const [words] = await recognizeWords(1, async () => ({ image: canvas, width: canvas.width, height: canvas.height }))
    return { pages: [{ text: '', words }] }
  }
  const task = loadPdf(req.data)
  try {
    const doc = await task.promise
    const pages = await recognizeWords(doc.numPages, async (i) => {
      const page = await doc.getPage(i + 1)
      const canvas = await drawPdfPage(page, WORDS_MAX_PX)
      page.cleanup()
      return { image: canvas, width: canvas.width, height: canvas.height }
    })
    return { pages: pages.map((words) => ({ text: '', words })) }
  } finally {
    await task.destroy()
  }
}

async function handlePdf(req: WorkerRequest): Promise<{ pages: WorkerPage[]; thumbnail?: Uint8Array }> {
  const task = loadPdf(req.data)
  const doc = await task.promise
  try {
    const pages: WorkerPage[] = []
    let thumbnail: Uint8Array | undefined
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i)
      const content = await page.getTextContent()
      const text = content.items
        .map((it) => ('str' in it ? it.str + (it.hasEOL ? '\n' : ' ') : ''))
        .join('')
        .replace(/[ \t]+\n/g, '\n')
      const entry: WorkerPage = { text }
      if (req.renderPages && i <= req.maxPages) entry.png = await renderPdfPage(page, OCR_MAX_PX)
      if (i === 1) {
        const base = page.getViewport({ scale: 1 })
        thumbnail = await renderPdfPage(page, Math.max(base.width, base.height) * (THUMB_WIDTH / base.width))
      }
      pages.push(entry)
      page.cleanup()
    }
    return { pages, thumbnail }
  } finally {
    await task.destroy()
  }
}

async function handleImage(req: WorkerRequest): Promise<{ pages: WorkerPage[]; thumbnail?: Uint8Array }> {
  const bitmap = await createImageBitmap(new Blob([req.data as BlobPart]))
  const draw = async (maxSide: number): Promise<Uint8Array> => {
    const { canvas } = scaledCanvas(bitmap.width, bitmap.height, maxSide)
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    return canvasToPng(canvas)
  }
  const page: WorkerPage = { text: '' }
  if (req.renderPages) page.png = await draw(OCR_MAX_PX)
  const thumbMax = Math.max(bitmap.width, bitmap.height) * (THUMB_WIDTH / bitmap.width)
  const thumbnail = await draw(thumbMax)
  bitmap.close()
  return { pages: [page], thumbnail }
}

window.worker.onJob(async (req) => {
  try {
    const result = req.words ? await handleWords(req) : req.kind === 'pdf' ? await handlePdf(req) : await handleImage(req)
    window.worker.reply({ jobId: req.jobId, ...result })
  } catch (err) {
    window.worker.reply({ jobId: req.jobId, error: (err as Error).message ?? String(err) })
  }
})
window.worker.ready()

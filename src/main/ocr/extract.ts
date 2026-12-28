import type { WorkerBridge } from './workerBridge'
import { visionOcr } from './vision'

/** Below this many characters per page the text layer is treated as missing. */
const MIN_CHARS_PER_PAGE = 50
const MAX_VISION_PAGES = 50
/** Rendered pages held in memory at once. */
const RENDER_BATCH = 5

export type FileKind = 'pdf' | 'image' | 'other'

const imageExt = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif'])

export function fileKind(ext: string): FileKind {
  const e = ext.toLowerCase()
  if (e === '.pdf') return 'pdf'
  if (imageExt.has(e)) return 'image'
  return 'other'
}

export function mimeFor(ext: string): string {
  const map: Record<string, string> = {
    '.pdf': 'application/pdf',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.bmp': 'image/bmp',
    '.gif': 'image/gif',
    '.txt': 'text/plain',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  }
  return map[ext.toLowerCase()] ?? 'application/octet-stream'
}

export interface ExtractResult {
  text: string
  source: 'pdf-text' | 'ollama-vision' | 'plain' | 'none'
}

export interface ExtractHooks {
  onProgress?: (msg: string) => void
  /** Called as soon as a thumbnail exists, even if OCR fails afterwards. */
  onThumbnail?: (png: Uint8Array) => Promise<void>
}

export interface VisionConfig {
  url: string
  model: string
}

export async function extractText(
  worker: WorkerBridge,
  data: Uint8Array,
  ext: string,
  vision: VisionConfig,
  hooks: ExtractHooks = {}
): Promise<ExtractResult> {
  const kind = fileKind(ext)
  if (ext.toLowerCase() === '.txt') return { text: Buffer.from(data).toString('utf8'), source: 'plain' }
  if (kind === 'other') return { text: '', source: 'none' }

  if (kind === 'pdf') {
    const first = await worker.run({ kind, data })
    if (first.thumbnail) await hooks.onThumbnail?.(first.thumbnail)
    const texts = first.pages.map((p) => p.text)
    const chars = texts.map((t) => t.replace(/\s/g, '').length)
    const mostlyText = chars.reduce((a, b) => a + b, 0) / Math.max(chars.length, 1) >= MIN_CHARS_PER_PAGE
    // a short last page of a text PDF needs no OCR, a scan added to it does
    const missing = first.pages
      .map((p, i) => ({ page: i + 1, ocr: chars[i]! < MIN_CHARS_PER_PAGE && (!mostlyText || !!p.scanned) }))
      .filter((p) => p.ocr)
      .map((p) => p.page)
      .slice(0, MAX_VISION_PAGES)
    if (!missing.length) return { text: joinPages(texts), source: 'pdf-text' }

    for (let i = 0; i < missing.length; i += RENDER_BATCH) {
      const batch = missing.slice(i, i + RENDER_BATCH)
      const { pages } = await worker.run({ kind, data, renderPages: batch })
      for (const [j, page] of batch.entries()) {
        hooks.onProgress?.(`Texterkennung Seite ${i + j + 1}/${missing.length}`)
        const png = pages[j]?.png
        if (png) texts[page - 1] = await visionOcr(vision.url, vision.model, png)
      }
    }
    return { text: joinPages(texts), source: 'ollama-vision' }
  }

  const rendered = await worker.run({ kind, data, renderPages: [1] })
  if (rendered.thumbnail) await hooks.onThumbnail?.(rendered.thumbnail)
  hooks.onProgress?.('Texterkennung Seite 1/1')
  const png = rendered.pages[0]?.png
  return { text: png ? (await visionOcr(vision.url, vision.model, png)).trim() : '', source: 'ollama-vision' }
}

function joinPages(pages: string[]): string {
  return pages.map((p) => p.trim()).filter(Boolean).join('\n\n')
}

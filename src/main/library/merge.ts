import { EncryptedPDFError, PDFDocument } from 'pdf-lib'
import type { PagePosition } from '@shared/types'
import { fileKind } from '../ocr/extract'

const A4_LONG_SIDE = 841.89

export interface MergePart {
  title: string
  data: Uint8Array
  ext: string
}

/** Re-encodes any image the browser can decode as an upright JPEG. */
export type ToJpeg = (image: Uint8Array) => Promise<Uint8Array>

/** Inserts the pages of `added` before or after those of `target`; images become pages. */
export async function mergeToPdf(target: MergePart, added: MergePart, position: PagePosition, toJpeg: ToJpeg): Promise<Uint8Array> {
  const pdf = await open(target, toJpeg)
  const other = await open(added, toJpeg)
  const pages = await pdf.copyPages(other, other.getPageIndices())
  pages.forEach((page, i) => (position === 'before' ? pdf.insertPage(i, page) : pdf.addPage(page)))
  return pdf.save()
}

/** Rewriting the file invalidates its signature. */
export function isSignedPdf(data: Uint8Array): boolean {
  return Buffer.from(data.buffer, data.byteOffset, data.byteLength).includes('/ByteRange')
}

async function open(part: MergePart, toJpeg: ToJpeg): Promise<PDFDocument> {
  const kind = fileKind(part.ext)
  if (kind === 'other') throw new Error(`„${part.title}“ ist weder PDF noch Bild`)
  try {
    return kind === 'pdf' ? await PDFDocument.load(part.data, { updateMetadata: false }) : await imageToPdf(part, toJpeg)
  } catch (err) {
    if (err instanceof EncryptedPDFError) throw new Error(`„${part.title}“ ist verschlüsselt oder gegen Änderungen geschützt`)
    throw new Error(`„${part.title}“ kann nicht gelesen werden: ${(err as Error).message}`)
  }
}

async function imageToPdf({ data, ext }: MergePart, toJpeg: ToJpeg): Promise<PDFDocument> {
  const pdf = await PDFDocument.create()
  const image =
    ext.toLowerCase() === '.png'
      ? await pdf.embedPng(data)
      : await pdf.embedJpg(isPlainJpeg(data) ? data : await toJpeg(data))
  const scale = A4_LONG_SIDE / Math.max(image.width, image.height)
  const [width, height] = [image.width * scale, image.height * scale]
  pdf.addPage([width, height]).drawImage(image, { x: 0, y: 0, width, height })
  return pdf
}

/** PDF viewers ignore the EXIF rotation, so such photos must be re-encoded. */
function isPlainJpeg(data: Uint8Array): boolean {
  return data[0] === 0xff && data[1] === 0xd8 && !Buffer.from(data.subarray(0, 65536)).includes('Exif\0\0')
}

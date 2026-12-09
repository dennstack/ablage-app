export interface JpegInfo {
  width: number
  height: number
  components: number
  /** Pixels per inch from the JFIF header, if present. */
  dpi: number | null
}

export function jpegInfo(buf: Buffer): JpegInfo {
  if (buf[0] !== 0xff || buf[1] !== 0xd8) throw new Error('Scan ist kein JPEG')
  let dpi: number | null = null
  let pos = 2
  while (pos + 4 <= buf.length) {
    if (buf[pos] !== 0xff) throw new Error('Beschädigtes JPEG')
    const marker = buf[pos + 1]!
    if (marker === 0xff) {
      pos++
      continue
    }
    const len = buf.readUInt16BE(pos + 2)
    if (marker === 0xe0 && buf.toString('latin1', pos + 4, pos + 9) === 'JFIF\0') {
      const unit = buf[pos + 11]
      const x = buf.readUInt16BE(pos + 12)
      if (unit === 1 && x > 1) dpi = x
      else if (unit === 2 && x > 1) dpi = Math.round(x * 2.54)
    }
    // SOF0–SOF15 except DHT (C4), JPG (C8) and DAC (CC)
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: buf.readUInt16BE(pos + 5), width: buf.readUInt16BE(pos + 7), components: buf[pos + 9]!, dpi }
    }
    pos += 2 + len
  }
  throw new Error('JPEG ohne Bildgröße')
}

export interface PdfPage {
  jpeg: Buffer
  /** Requested scan resolution, used when the JPEG does not state a plausible one. */
  dpi: number
}

/** Builds a PDF with one page per JPEG, sized by its resolution. */
export function jpegsToPdf(pages: PdfPage[]): Buffer {
  const chunks: Buffer[] = []
  const offsets: number[] = []
  let length = 0
  const push = (b: Buffer | string): void => {
    const buf = typeof b === 'string' ? Buffer.from(b, 'latin1') : b
    chunks.push(buf)
    length += buf.length
  }
  const obj = (n: number, ...parts: (Buffer | string)[]): void => {
    offsets[n] = length
    push(`${n} 0 obj\n`)
    for (const p of parts) push(p)
    push('\nendobj\n')
  }

  push('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n')
  const pageIds = pages.map((_, i) => 3 + i * 3)
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>')
  obj(2, `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`)

  pages.forEach(({ jpeg, dpi: fallbackDpi }, i) => {
    const info = jpegInfo(jpeg)
    // 72/96 in JFIF is usually an encoder default, not the scan resolution
    const dpi = info.dpi && info.dpi >= 100 && info.dpi <= 1200 ? info.dpi : fallbackDpi
    const w = ((info.width * 72) / dpi).toFixed(2)
    const h = ((info.height * 72) / dpi).toFixed(2)
    const [pageId, imgId, contentId] = [pageIds[i]!, pageIds[i]! + 1, pageIds[i]! + 2]
    const colorSpace = info.components === 1 ? '/DeviceGray' : info.components === 4 ? '/DeviceCMYK' : '/DeviceRGB'
    const content = `q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`
    obj(pageId, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im0 ${imgId} 0 R >> >> /Contents ${contentId} 0 R >>`)
    obj(
      imgId,
      `<< /Type /XObject /Subtype /Image /Width ${info.width} /Height ${info.height} /ColorSpace ${colorSpace} /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`,
      jpeg,
      '\nendstream'
    )
    obj(contentId, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`)
  })

  const count = 3 + pages.length * 3
  const xref = length
  push(`xref\n0 ${count}\n0000000000 65535 f \n`)
  for (let n = 1; n < count; n++) push(`${String(offsets[n]).padStart(10, '0')} 00000 n \n`)
  push(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`)
  return Buffer.concat(chunks)
}

import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

export function loadPdf(data: Uint8Array): pdfjs.PDFDocumentLoadingTask {
  return pdfjs.getDocument({
    data,
    wasmUrl: './pdfjs/wasm/',
    cMapUrl: './pdfjs/cmaps/',
    standardFontDataUrl: './pdfjs/standard_fonts/'
  })
}

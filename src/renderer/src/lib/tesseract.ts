import { createWorker, OEM, PSM, type ImageLike } from 'tesseract.js'
import type { WordBox } from '@shared/find'

interface PageImage {
  image: ImageLike
  width: number
  height: number
}

/** Recognizes pages one by one, so only one page image is in memory. */
export async function recognizeWords(count: number, render: (index: number) => Promise<PageImage>): Promise<WordBox[][]> {
  const worker = await createWorker('deu', OEM.LSTM_ONLY, {
    workerPath: './tesseract/worker.min.js',
    corePath: './tesseract',
    langPath: './tesseract',
    workerBlobURL: false,
    cacheMethod: 'none'
  })
  try {
    await worker.setParameters({ tessedit_pageseg_mode: PSM.AUTO })
    const pages: WordBox[][] = []
    for (let i = 0; i < count; i++) {
      const { image, width, height } = await render(i)
      const { data } = await worker.recognize(image, {}, { text: false, blocks: true })
      const words = (data.blocks ?? []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines.flatMap((l) => l.words)))
      pages.push(
        words
          .filter((w) => w.text.trim())
          .map(({ text, bbox }) => ({
            text,
            x: bbox.x0 / width,
            y: bbox.y0 / height,
            w: (bbox.x1 - bbox.x0) / width,
            h: (bbox.y1 - bbox.y0) / height
          }))
      )
    }
    return pages
  } finally {
    await worker.terminate()
  }
}

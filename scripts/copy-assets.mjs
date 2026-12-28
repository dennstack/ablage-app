// Runtime files that cannot be bundled: pdf.js decoders, CMaps and fonts; Tesseract worker, core and language data.
import { cpSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const publicDir = join(import.meta.dirname, '..', 'src', 'renderer', 'public')

function copy(pkg, from, to) {
  const target = join(publicDir, to)
  mkdirSync(dirname(target), { recursive: true })
  cpSync(join(dirname(require.resolve(`${pkg}/package.json`)), from), target, { recursive: true })
}

for (const dir of ['wasm', 'cmaps', 'standard_fonts']) copy('pdfjs-dist', dir, `pdfjs/${dir}`)

copy('tesseract.js', 'dist/worker.min.js', 'tesseract/worker.min.js')
for (const variant of ['', '-simd', '-relaxedsimd']) {
  const file = `tesseract-core${variant}-lstm.wasm.js`
  copy('tesseract.js-core', file, `tesseract/${file}`)
}
copy('@tesseract.js-data/deu', '4.0.0_best_int/deu.traineddata.gz', 'tesseract/deu.traineddata.gz')
console.log(`assets copied to ${publicDir}`)

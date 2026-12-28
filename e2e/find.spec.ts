import { mkdirSync, writeFileSync } from 'node:fs'
import { expect, test, type AblageApp } from './fixtures'

function pdf(pages: string[][]): string {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>']
  const kids: string[] = []
  for (const lines of pages) {
    const stream = `BT /F1 14 Tf 72 720 Td 20 TL ${lines.map((l) => `(${l}) Tj T*`).join(' ')} ET`
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`)
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${objects.length} 0 R >>`
    )
    kids.push(`${objects.length} 0 R`)
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${kids.length} >>`
  let out = '%PDF-1.4\n'
  const offsets = objects.map((o, i) => {
    const at = out.length
    out += `${i + 1} 0 obj\n${o}\nendobj\n`
    return at
  })
  const xref = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`
  return `${out}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
}

const FILLER = 'Dieser Absatz enthaelt genug Text fuer die Textebene des Dokuments.'

async function importPdf(app: AblageApp, dir: string): Promise<string> {
  mkdirSync(dir, { recursive: true })
  const file = `${dir}/vertrag.pdf`
  writeFileSync(file, pdf([['Stromvertrag Nummer 1', FILLER], [FILLER], ['Der Stromvertrag endet bald', FILLER]]))
  const [result] = await app.invoke('documents:importPaths', [file])
  await expect.poll(async () => (await app.invoke('dashboard:get')).counts.pending).toBe(0)
  expect((await app.invoke('documents:get', result.id)).ocr_source).toBe('pdf-text')
  return result.id
}

test('Ctrl+F marks hits in the PDF and steps through them', async ({ app }, testInfo) => {
  const { page } = app
  const id = await importPdf(app, testInfo.outputPath('pdf'))
  await page.evaluate((h) => {
    location.hash = h
  }, `#/documents/${id}`)
  await expect(page.locator('.textLayer').first()).toContainText('Stromvertrag')

  await page.keyboard.press('Control+f')
  const bar = page.getByRole('search')
  await expect(bar.getByLabel('Suchtext')).toBeFocused()
  await page.keyboard.type('stromvertrag')
  await expect(bar.getByRole('status')).toHaveText('1 / 2')
  await expect(page.locator('.highlight.selected')).toHaveText('Stromvertrag')
  await page.screenshot({ path: testInfo.outputPath('find.png') })

  await page.keyboard.press('Enter')
  await expect(bar.getByRole('status')).toHaveText('2 / 2')
  await expect(page.locator('.page[data-page-number="3"] .highlight.selected')).toBeInViewport()
  await page.keyboard.press('Shift+Enter')
  await expect(bar.getByRole('status')).toHaveText('1 / 2')

  await bar.getByLabel('Suchtext').fill('bald stromvertrag')
  await expect(bar.getByRole('status')).toHaveText(/ \/ 3$/)
  await bar.getByLabel('Suchtext').fill('gibtesnicht')
  await expect(bar.getByRole('status')).toHaveText('Keine Treffer')

  await page.keyboard.press('Escape')
  await expect(bar).toHaveCount(0)
  await expect(page.locator('.highlight')).toHaveCount(0)
  await expect(page).toHaveURL(new RegExp(id))
})

test('the list query is taken over into the PDF', async ({ app }, testInfo) => {
  const { page } = app
  await importPdf(app, testInfo.outputPath('pdf'))
  await page.locator('#document-search').fill('stromvertrag')
  await page.locator('[data-doc-index="0"]').click()
  await expect(page.getByLabel('Suchtext')).toHaveValue('stromvertrag')
  await expect(page.getByRole('search').getByRole('status')).toHaveText('1 / 2')
})

test('documents without a text layer show hits in the recognized text', async ({ app }) => {
  const { page } = app
  const doc = await app.addDocument('Notiz', 'rechnung')
  await page.evaluate((h) => {
    location.hash = h
  }, `#/documents/${doc.id}`)
  await page.getByTitle('Im Dokument suchen (Strg+F)').click()
  await page.getByLabel('Suchtext').fill('inhalt')
  await expect(page.locator('mark')).toHaveText('Inhalt')
  await expect(page.locator('mark')).toBeVisible()
  await expect(page.getByRole('search').getByRole('status')).toHaveText('1 / 1')
})

import { expect, test, type AblageApp } from './fixtures'

function inDays(n: number): string {
  const d = new Date()
  d.setDate(d.getDate() + n)
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-')
}

async function open(app: AblageApp, hash: string): Promise<void> {
  await app.page.evaluate((h) => {
    location.hash = h
  }, hash)
}

test('a deadline can be added, shows on the dashboard and survives reclassification', async ({ app }) => {
  const { page } = app
  const doc = await app.addDocument('Mietvertrag', 'rechnung')
  await open(app, `#/documents/${doc.id}`)
  await page.getByRole('button', { name: 'Frist hinzufügen' }).click()
  const form = page.getByRole('form', { name: 'Neue Frist' })

  await form.getByLabel('Beschreibung').fill('Wohnung kündigen')
  await form.getByRole('button', { name: 'Hinzufügen' }).click()
  await expect(form).toBeVisible() // the date is required
  expect((await app.invoke('documents:get', doc.id)).deadlines).toEqual([])

  await form.getByLabel('Art').click()
  await page.keyboard.press('Escape')
  await expect(form).toBeVisible()
  await form.getByLabel('Art').click()
  await page.getByRole('option', { name: 'Kündigung' }).click()
  await form.getByLabel('Fällig am').fill(inDays(100))
  await form.getByLabel('Betrag (€)').fill('12.50')
  await form.getByLabel('Kündigungsfrist (Tage)').fill('90')
  await form.getByRole('button', { name: 'Hinzufügen' }).click()
  await expect(form).toHaveCount(0)

  const saved = { type: 'kuendigung', due_date: inDays(100), amount: 12.5, notice_days: 90, description: 'Wohnung kündigen', done: false, manual: true }
  expect(app.sidecar(doc.id).deadlines).toEqual([{ id: expect.any(String), ...saved }])

  await app.invoke('documents:reclassify', doc.id)
  await expect.poll(async () => (await app.invoke('dashboard:get')).counts.pending).toBe(0)
  await open(app, '#/')
  await expect(page.getByRole('link', { name: /Wohnung kündigen/ })).toBeVisible()
  expect((await app.invoke('documents:get', doc.id)).deadlines).toEqual([{ id: expect.any(String), ...saved }])
})

test('a detected deadline can be edited; Escape cancels without leaving', async ({ app }) => {
  const { page } = app
  const doc = await app.addDocument('Strom', 'rechnung')
  await app.invoke('documents:update', doc.id, {
    deadlines: [{ id: 'ki', type: 'Mahnfrist', due_date: inDays(3), amount: 80, notice_days: null, description: 'Abschlag', done: false }]
  })
  await open(app, `#/documents/${doc.id}`)
  const form = page.getByRole('form', { name: 'Frist bearbeiten' })

  await page.getByRole('button', { name: 'Frist bearbeiten' }).click()
  await form.getByLabel('Beschreibung').fill('verworfen')
  await page.keyboard.press('Escape')
  await expect(form).toHaveCount(0)
  await expect(page.getByText('Abschlag')).toBeVisible()

  await page.getByRole('button', { name: 'Frist bearbeiten' }).click()
  await expect(form.getByLabel('Art')).toHaveText('Mahnfrist')
  await form.getByLabel('Fällig am').fill(inDays(8))
  await form.getByLabel('Betrag (€)').fill('abc')
  await form.getByRole('button', { name: 'Übernehmen' }).click()
  await expect(page.getByText('Ungültiger Betrag')).toBeVisible()
  await form.getByLabel('Betrag (€)').fill('75,5')
  await form.getByLabel('Betrag (€)').press('Enter')
  await expect(form).toHaveCount(0)
  expect((await app.invoke('documents:get', doc.id)).deadlines).toEqual([
    {
      id: 'ki',
      type: 'Mahnfrist',
      due_date: inDays(8),
      amount: 75.5,
      notice_days: null,
      description: 'Abschlag',
      done: false,
      manual: true,
      origin: { type: 'Mahnfrist', due_date: inDays(3) }
    }
  ])
  await page.getByRole('button', { name: 'Frist bearbeiten' }).click()
  await expect(form.getByLabel('Betrag (€)')).toHaveValue('75,5')
  await expect(form.getByLabel('Fällig am')).toHaveValue(inDays(8))
})

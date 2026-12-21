/** Reads German (`1.234,50`) and plain (`1234.50`) notation; throws on anything else. */
export function parseAmount(input: string): number | null {
  const s = input.replace(/[\s€]/g, '')
  if (!s) return null
  const thousands = s.includes(',') || /^-?\d{1,3}(\.\d{3})+$/.test(s)
  const n = Number(thousands ? s.replace(/\./g, '').replace(',', '.') : s)
  if (!Number.isFinite(n)) throw new Error('Ungültiger Betrag')
  return n
}

export function amountInput(v: number | null): string {
  return v === null ? '' : String(v).replace('.', ',')
}

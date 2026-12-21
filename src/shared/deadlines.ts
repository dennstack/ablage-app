import type { Deadline, DeadlineFields } from './types'

export const MAX_NOTICE_DAYS = 3650

export const deadlineTypes: Record<string, string> = {
  zahlung: 'Zahlung',
  kuendigung: 'Kündigung',
  vertragsende: 'Vertragsende',
  frist: 'Frist'
}

export function deadlineTypeLabel(type: string): string {
  return deadlineTypes[type] ?? type
}

/** Applies user input; without `before` it creates a new deadline. */
export function editDeadline(before: Deadline | null, fields: DeadlineFields): Deadline {
  if (!before) return { id: crypto.randomUUID(), ...fields, done: false, manual: true }
  const origin = before.manual ? before.origin : { type: before.type, due_date: before.due_date }
  return { ...before, ...fields, manual: true, ...(origin && { origin }) }
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

export function localToday(now = new Date()): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

/** Last day to act: a notice period ends before the due date. */
export function actionDate(d: Pick<Deadline, 'due_date' | 'notice_days'>): string | null {
  if (!d.due_date) return null
  return d.notice_days ? addDays(d.due_date, -d.notice_days) : d.due_date
}

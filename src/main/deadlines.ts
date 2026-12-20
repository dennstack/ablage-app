import { randomUUID } from 'node:crypto'
import type { Deadline } from '@shared/types'
import type { DeadlineHint } from './classifier/types'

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

/** New hints replace the old list; a deadline with the same type and date keeps its id and done flag. */
export function mergeDeadlines(previous: Deadline[], hints: DeadlineHint[]): Deadline[] {
  return hints.map((h) => {
    const match = previous.find((p) => p.type === h.type && p.due_date === h.due_date)
    return { id: match?.id ?? randomUUID(), ...h, done: match?.done ?? false }
  })
}

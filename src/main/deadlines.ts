import { randomUUID } from 'node:crypto'
import type { Deadline } from '@shared/types'
import type { DeadlineHint } from './classifier/types'

/**
 * New hints replace what the classifier found before; the same type and date keeps id and done flag.
 * Deadlines the user created or edited stay as they are and suppress the hint they stem from.
 */
export function mergeDeadlines(previous: Deadline[], hints: DeadlineHint[]): Deadline[] {
  const same = (a: { type: string; due_date: string | null }, b: DeadlineHint): boolean => a.type === b.type && a.due_date === b.due_date
  const manual = previous.filter((p) => p.manual)
  const detected = previous.filter((p) => !p.manual)
  const merged = hints
    .filter((h) => !manual.some((m) => same(m, h) || (m.origin && same(m.origin, h))))
    .map((h) => {
      const i = detected.findIndex((p) => same(p, h))
      // each old deadline is used once, otherwise two hints would share an id
      const [match] = i < 0 ? [] : detected.splice(i, 1)
      return { id: match?.id ?? randomUUID(), ...h, done: match?.done ?? false }
    })
  return [...manual, ...merged]
}

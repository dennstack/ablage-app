import { randomUUID } from 'node:crypto'
import type { Deadline } from '@shared/types'
import type { DeadlineHint } from './classifier/types'

/** New hints replace the old list; a deadline with the same type and date keeps its id and done flag. */
export function mergeDeadlines(previous: Deadline[], hints: DeadlineHint[]): Deadline[] {
  return hints.map((h) => {
    const match = previous.find((p) => p.type === h.type && p.due_date === h.due_date)
    return { id: match?.id ?? randomUUID(), ...h, done: match?.done ?? false }
  })
}

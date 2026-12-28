import { useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactNode, type Ref } from 'react'
import { findMatches } from '@shared/find'
import type { FindHandle, FindResult } from './FindBar'

export function FindText({
  ref,
  text,
  query,
  onResult
}: {
  ref?: Ref<FindHandle>
  text: string
  query: string
  onResult: (r: FindResult) => void
}) {
  const matches = useMemo(() => findMatches(text, query), [text, query])
  const [index, setIndex] = useState(0)
  const currentRef = useRef<HTMLElement>(null)
  const total = matches.length

  useEffect(() => setIndex(0), [matches])
  useEffect(() => {
    if (!query) return
    onResult({ current: total ? index + 1 : 0, total })
    currentRef.current?.scrollIntoView({ block: 'center' })
  }, [query, index, total, matches, onResult])

  useImperativeHandle(ref, () => ({ step: (delta) => setIndex((i) => (total ? (i + delta + total) % total : 0)) }), [total])

  const parts: ReactNode[] = []
  let pos = 0
  matches.forEach(([start, end], i) => {
    parts.push(
      text.slice(pos, start),
      <mark key={i} ref={i === index ? currentRef : undefined} className={i === index ? 'bg-orange-400 dark:bg-orange-500/70' : undefined}>
        {text.slice(start, end)}
      </mark>
    )
    pos = end
  })
  return (
    <>
      {parts}
      {text.slice(pos)}
    </>
  )
}

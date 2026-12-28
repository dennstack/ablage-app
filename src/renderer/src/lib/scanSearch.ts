import { useEffect, useMemo, useState } from 'react'
import { findWords, type Hit, type WordBox } from '@shared/find'
import { api, errorMessage } from './api'

export interface ScanSearch {
  hits: Hit[]
  index: number
  step: (delta: 1 | -1) => void
  status: 'idle' | 'loading' | 'ready' | 'error'
  error: string | null
}

/** Word positions are fetched on the first search in a scan. */
export function useScanSearch(id: string, query: string): ScanSearch {
  const [loaded, setLoaded] = useState<{ id: string; pages: WordBox[][] } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [index, setIndex] = useState(0)
  const active = !!query
  const pages = loaded?.id === id ? loaded.pages : null

  useEffect(() => {
    if (!active || pages) return
    let stale = false
    setError(null)
    api['documents:words'](id).then(
      (p) => !stale && setLoaded({ id, pages: p }),
      (err) => !stale && setError(errorMessage(err))
    )
    return () => {
      stale = true
    }
  }, [id, active, pages])

  const hits = useMemo(() => (pages && query ? findWords(pages, query) : []), [pages, query])
  useEffect(() => setIndex(0), [hits])

  return {
    hits,
    index: Math.min(index, Math.max(hits.length - 1, 0)),
    step: (delta) => setIndex((i) => (hits.length ? (i + delta + hits.length) % hits.length : 0)),
    status: !active ? 'idle' : pages ? 'ready' : error ? 'error' : 'loading',
    error
  }
}

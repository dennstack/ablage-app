import type { Ref } from 'react'
import { ChevronDown, ChevronUp, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

export interface FindResult {
  current: number
  total: number
}

export interface FindHandle {
  step(delta: 1 | -1): void
}

export function FindBar({
  inputRef,
  autoFocus,
  query,
  result,
  hint,
  onQuery,
  onStep,
  onClose
}: {
  inputRef: Ref<HTMLInputElement>
  autoFocus: boolean
  query: string
  result: FindResult
  hint?: string
  onQuery: (q: string) => void
  onStep: (delta: 1 | -1) => void
  onClose: () => void
}) {
  return (
    <div role="search" aria-label="Im Dokument suchen" className="flex items-center gap-2 border-b bg-background px-4 py-2">
      <Input
        ref={inputRef}
        autoFocus={autoFocus}
        value={query}
        onChange={(e) => onQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' && e.key !== 'Escape') return
          e.preventDefault()
          if (e.key === 'Escape') onClose()
          else onStep(e.shiftKey ? -1 : 1)
        }}
        placeholder="Im Dokument suchen …"
        aria-label="Suchtext"
        className="h-8 max-w-xs"
      />
      <span role="status" className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">
        {query.trim() && (result.total > 0 ? `${result.current} / ${result.total}` : 'Keine Treffer')}
      </span>
      {hint && <span className="truncate text-xs text-muted-foreground">{hint}</span>}
      <div className="ml-auto flex">
        <Button variant="ghost" size="icon" className="size-8" title="Vorheriger Treffer" disabled={!result.total} onClick={() => onStep(-1)}>
          <ChevronUp />
        </Button>
        <Button variant="ghost" size="icon" className="size-8" title="Nächster Treffer" disabled={!result.total} onClick={() => onStep(1)}>
          <ChevronDown />
        </Button>
        <Button variant="ghost" size="icon" className="size-8" title="Suche schließen" onClick={onClose}>
          <X />
        </Button>
      </div>
    </div>
  )
}

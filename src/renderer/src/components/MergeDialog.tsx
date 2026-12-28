import { useEffect, useState } from 'react'
import { Combine, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import type { Document, DocumentListItem, PagePosition } from '@shared/types'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { api, errorMessage } from '@/lib/api'
import { useData, useDebounced } from '@/lib/hooks'
import { cn } from '@/lib/utils'
import { SignatureWarning } from './SignatureWarning'

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  target: Document
}

export function MergeDialog({ open, onOpenChange, target }: Props) {
  const [merging, setMerging] = useState(false)
  return (
    <Dialog open={open} onOpenChange={(v) => !merging && onOpenChange(v)}>
      <DialogContent className="sm:max-w-xl">
        <MergeForm target={target} merging={merging} setMerging={setMerging} onDone={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  )
}

function MergeForm({
  target,
  merging,
  setMerging,
  onDone
}: {
  target: Document
  merging: boolean
  setMerging: (v: boolean) => void
  onDone: () => void
}) {
  const [query, setQuery] = useState('')
  const [other, setOther] = useState<DocumentListItem | null>(null)
  const [position, setPosition] = useState<PagePosition>('after')
  const q = useDebounced(query.trim())
  const { data } = useData(() => api['documents:list']({ q, limit: 50 }), [q])
  const items = (data?.items ?? []).filter((d) => d.id !== target.id && mergeable(d))

  useEffect(() => setOther(null), [q])

  const merge = async (): Promise<void> => {
    if (!other) return
    setMerging(true)
    try {
      await api['documents:merge'](target.id, other.id, position)
      toast.success('Dokumente zusammengeführt', { description: `„${other.title}“ liegt im Papierkorb` })
      onDone()
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setMerging(false)
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Mit Dokument zusammenführen</DialogTitle>
        <DialogDescription>
          „{target.title}“ behält seine Metadaten und erhält die Seiten des gewählten Dokuments. Dieses wandert in den Papierkorb.
        </DialogDescription>
      </DialogHeader>

      <Input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Dokument suchen …"
        aria-label="Dokument suchen"
        disabled={merging}
      />
      <div role="radiogroup" aria-label="Dokument" className="h-64 overflow-y-auto rounded-md border p-1">
        {items.map((d) => (
          <button
            key={d.id}
            type="button"
            role="radio"
            aria-checked={other?.id === d.id}
            disabled={merging}
            onClick={() => setOther(d)}
            className={cn('block w-full rounded px-3 py-2 text-left text-sm hover:bg-accent', other?.id === d.id && 'bg-accent ring-1 ring-primary')}
          >
            <span className="block truncate font-medium">{d.title}</span>
            <span className="block truncate text-xs text-muted-foreground">{[d.doc_date, d.sender].filter(Boolean).join(' · ') || d.original_filename}</span>
          </button>
        ))}
        {data && items.length === 0 && <p className="p-3 text-sm text-muted-foreground">Kein passendes PDF oder Bild gefunden.</p>}
      </div>

      <div className="space-y-1.5">
        <Label>Position der neuen Seiten</Label>
        <Select value={position} onValueChange={(v) => setPosition(v as PagePosition)} disabled={merging}>
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="after">Dahinter</SelectItem>
            <SelectItem value="before">Davor</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <SignatureWarning ids={other ? [target.id, other.id] : [target.id]} />

      <DialogFooter>
        <Button onClick={() => void merge()} disabled={!other || merging}>
          {merging ? <Loader2 className="animate-spin" /> : <Combine />}
          Zusammenführen
        </Button>
      </DialogFooter>
    </>
  )
}

function mergeable(d: DocumentListItem): boolean {
  const done = d.status !== 'pending' && d.status !== 'processing'
  return done && (d.mime_type === 'application/pdf' || d.mime_type.startsWith('image/'))
}

import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router'
import { toast } from 'sonner'
import { ArrowLeft, Check, Combine, ExternalLink, FolderOpen, MoreHorizontal, RefreshCw, ScanLine, Search, Sparkles, Trash2 } from 'lucide-react'
import { amountInput, parseAmount } from '@shared/amount'
import type { Document, DocumentPatch } from '@shared/types'
import { CategorySelect } from '@/components/CategorySelect'
import { ConfirmTrash } from '@/components/ConfirmTrash'
import { DeadlineCard } from '@/components/DeadlineCard'
import { FindBar, type FindHandle, type FindResult } from '@/components/FindBar'
import { FindText } from '@/components/FindText'
import { ImageViewer } from '@/components/ImageViewer'
import { MergeDialog } from '@/components/MergeDialog'
import { ScanDialog } from '@/components/ScanDialog'
import { StatusBadge } from '@/components/StatusBadge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { api, errorMessage } from '@/lib/api'
import { formatDateTime } from '@/lib/format'
import { useCategories, useData } from '@/lib/hooks'
import { useHotkeys } from '@/lib/hotkeys'
import { useScanSearch } from '@/lib/scanSearch'

const PdfViewer = lazy(() => import('@/components/PdfViewer').then((m) => ({ default: m.PdfViewer })))

interface FormState {
  title: string
  category_id: string
  sender: string
  doc_date: string
  amount: string
}

function toForm(d: Document): FormState {
  return {
    title: d.title,
    category_id: d.category_id,
    sender: d.sender ?? '',
    doc_date: d.doc_date ?? '',
    amount: amountInput(d.amount)
  }
}

function toPatch(f: FormState): DocumentPatch {
  return {
    title: f.title.trim(),
    category_id: f.category_id,
    sender: f.sender.trim() || null,
    doc_date: f.doc_date || null,
    amount: parseAmount(f.amount)
  }
}

export function DocumentDetail() {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const location = useLocation()
  const titleRef = useRef<HTMLInputElement>(null)
  const { categories } = useCategories()
  const { data: doc, loading, reload } = useData(() => api['documents:get'](id), [id])
  const [form, setForm] = useState<FormState | null>(null)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [scanOpen, setScanOpen] = useState(false)
  const [mergeOpen, setMergeOpen] = useState(false)

  const initialQuery = (location.state as { q?: string } | null)?.q ?? ''
  const findInput = useRef<HTMLInputElement>(null)
  const findHandle = useRef<FindHandle>(null)
  const [findOpen, setFindOpen] = useState(!!initialQuery)
  const [findFocus, setFindFocus] = useState(false)
  const [findQuery, setFindQuery] = useState(initialQuery)
  const [findResult, setFindResult] = useState<FindResult>({ current: 0, total: 0 })

  const isPdf = doc?.mime_type === 'application/pdf'
  const isImage = !!doc?.mime_type.startsWith('image/')
  // a PDF whose text recognition failed has no source either
  const isScan = isImage || (isPdf && (doc?.ocr_source === 'ollama-vision' || (!doc?.ocr_source && doc?.status === 'error')))
  const activeQuery = findOpen ? findQuery.trim() : ''
  const scan = useScanSearch(id, isScan ? activeQuery : '')
  const findIn = isScan && scan.hits.length > 0 ? 'scan' : isPdf && !isScan ? 'pdf' : 'text'
  const findHint =
    findIn !== 'text'
      ? undefined
      : {
          idle: isScan ? undefined : 'Treffer unter „Erkannter Text“',
          loading: 'Positionen im Scan werden ermittelt …',
          ready: 'Nicht im Scan gefunden, siehe „Erkannter Text“',
          error: `Markieren im Scan nicht möglich: ${scan.error}`
        }[scan.status]

  const openFind = (): void => {
    setFindFocus(true)
    setFindOpen(true)
    findInput.current?.select()
  }

  // live updates from the pipeline must not overwrite unsaved edits
  useEffect(() => {
    if (doc && !dirty) setForm(toForm(doc))
  }, [doc, dirty])

  const ready = !!form
  useEffect(() => {
    if (ready && (location.state as { edit?: boolean } | null)?.edit) titleRef.current?.focus()
  }, [ready, location.state])

  useHotkeys({
    e: () => titleRef.current?.focus(),
    delete: () => setConfirmDelete(true),
    'mod+f': openFind,
    'mod+s': () => {
      if (dirty && !saving) void save()
    },
    escape: (e) => {
      if (e.target instanceof HTMLElement && e.target.matches('input, textarea, select')) e.target.blur()
      else navigate(-1)
    }
  }, ready)

  const set = (key: keyof FormState, value: string): void => {
    setForm((f) => f && { ...f, [key]: value })
    setDirty(true)
  }

  async function save(): Promise<void> {
    if (!form) return
    setSaving(true)
    try {
      const updated = await api['documents:update'](id, toPatch(form))
      setForm(toForm(updated))
      setDirty(false)
      toast.success('Gespeichert', { description: updated.relative_path })
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  if (loading && !doc) return null
  if (!doc || !form) return <p className="p-8 text-muted-foreground">Dokument nicht gefunden.</p>

  const run = (fn: () => Promise<unknown>, msg: string) => async () => {
    try {
      await fn()
      toast.success(msg)
    } catch (err) {
      toast.error(errorMessage(err))
    }
  }

  const fileUrl = `ablage://file/${doc.id}?v=${doc.file_hash}`
  const busy = doc.status === 'pending' || doc.status === 'processing'

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-3 border-b px-6 py-3">
        <Button variant="ghost" size="icon" onClick={() => navigate(-1)}>
          <ArrowLeft />
        </Button>
        <h1 className="truncate text-lg font-semibold">{doc.title}</h1>
        <StatusBadge status={doc.status} message={doc.status_message} />
        <div className="ml-auto flex items-center gap-2">
          <Button variant="outline" size="icon" title="Im Dokument suchen (Strg+F)" onClick={openFind}>
            <Search />
          </Button>
          <Button variant="outline" onClick={run(() => api['documents:openExternal'](id), 'Geöffnet')}>
            <ExternalLink /> Öffnen
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="icon">
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={run(() => api['documents:showInFolder'](id), 'Im Explorer angezeigt')}>
                <FolderOpen /> Im Explorer zeigen
              </DropdownMenuItem>
              {(isPdf || isImage) && (
                <>
                  <DropdownMenuItem disabled={busy} onSelect={() => setScanOpen(true)}>
                    <ScanLine /> Seiten hinzuscannen …
                  </DropdownMenuItem>
                  <DropdownMenuItem disabled={busy} onSelect={() => setMergeOpen(true)}>
                    <Combine /> Mit Dokument zusammenführen …
                  </DropdownMenuItem>
                </>
              )}
              <DropdownMenuItem disabled={busy} onSelect={run(() => api['documents:reclassify'](id), 'Klassifikation gestartet')}>
                <Sparkles /> Neu klassifizieren
              </DropdownMenuItem>
              <DropdownMenuItem disabled={busy} onSelect={run(() => api['documents:reprocess'](id), 'Verarbeitung gestartet')}>
                <RefreshCw /> Texterkennung wiederholen
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={() => setConfirmDelete(true)}>
                <Trash2 /> In den Papierkorb
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_420px]">
        <div className="flex min-h-0 flex-col bg-muted/40">
          {findOpen && (
            <FindBar
              inputRef={findInput}
              autoFocus={findFocus}
              query={findQuery}
              result={findIn === 'scan' ? { current: scan.index + 1, total: scan.hits.length } : findResult}
              hint={findHint}
              onQuery={setFindQuery}
              onStep={(delta) => (findIn === 'scan' ? scan.step(delta) : findHandle.current?.step(delta))}
              onClose={() => setFindOpen(false)}
            />
          )}
          <div className="min-h-0 flex-1">
            {isPdf ? (
              <Suspense fallback={null}>
                <PdfViewer
                  key={fileUrl}
                  ref={findIn === 'pdf' ? findHandle : undefined}
                  url={fileUrl}
                  query={findIn === 'pdf' ? activeQuery : ''}
                  hits={scan.hits}
                  hitIndex={scan.index}
                  onResult={setFindResult}
                />
              </Suspense>
            ) : isImage ? (
              <ImageViewer key={fileUrl} url={fileUrl} title={doc.title} hits={scan.hits} hitIndex={scan.index} />
            ) : (
              <div className="flex h-full flex-col items-center justify-center gap-3 text-muted-foreground">
                <p>Keine Vorschau für {doc.original_filename}</p>
                <Button variant="outline" onClick={run(() => api['documents:openExternal'](id), 'Geöffnet')}>
                  <ExternalLink /> Mit Standardprogramm öffnen
                </Button>
              </div>
            )}
          </div>
        </div>

        <aside className="min-h-0 space-y-4 overflow-y-auto border-l p-5">
          <Card className="gap-4">
            <CardHeader>
              <CardTitle>Metadaten</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <Field label="Titel">
                <Input ref={titleRef} value={form.title} onChange={(e) => set('title', e.target.value)} />
              </Field>
              <Field label="Kategorie">
                <CategorySelect categories={categories} value={form.category_id} onChange={(v) => set('category_id', v)} />
              </Field>
              <Field label="Absender">
                <Input value={form.sender} onChange={(e) => set('sender', e.target.value)} />
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Datum">
                  <Input type="date" value={form.doc_date} onChange={(e) => set('doc_date', e.target.value)} />
                </Field>
                <Field label="Betrag (€)">
                  <Input inputMode="decimal" value={form.amount} onChange={(e) => set('amount', e.target.value)} placeholder="0,00" />
                </Field>
              </div>
              <div className="flex gap-2">
                <Button className="flex-1" disabled={!dirty || saving} onClick={() => void save()}>
                  Speichern
                </Button>
                {dirty && (
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setForm(toForm(doc))
                      setDirty(false)
                    }}
                  >
                    Verwerfen
                  </Button>
                )}
              </div>
            </CardContent>
          </Card>

          {doc.status === 'review' && (
            <Card className="gap-3 border-amber-500/50 py-4">
              <CardContent className="space-y-3 px-4 text-sm">
                <p>{doc.status_message ?? 'Bitte Einordnung prüfen.'}</p>
                <p className="text-xs text-muted-foreground">Speichern geänderter Metadaten bestätigt ebenfalls.</p>
                <Button size="sm" variant="outline" onClick={run(() => api['documents:confirm'](id), 'Bestätigt')}>
                  <Check /> Einordnung bestätigen
                </Button>
              </CardContent>
            </Card>
          )}

          <DeadlineCard
            key={id}
            deadlines={doc.deadlines}
            onSave={async (deadlines) => {
              await api['documents:update'](id, { deadlines })
              // the change event is delayed; the next edit must not start from the old list
              await reload()
            }}
          />

          {doc.status === 'error' && doc.status_message && (
            <Card className="gap-2 border-destructive/40 py-4">
              <CardContent className="px-4 text-sm text-destructive">{doc.status_message}</CardContent>
            </Card>
          )}

          <Card className="gap-3 py-4">
            <CardContent className="space-y-1.5 px-4 text-xs text-muted-foreground">
              <Info label="Datei" value={doc.relative_path} />
              <Info label="Original" value={doc.original_filename} />
              <Info label="Text" value={doc.ocr_source ?? '–'} />
              <Info label="Klassifikation" value={doc.classifier_source ?? '–'} />
              <Info label="Importiert" value={formatDateTime(doc.created_at)} />
              <Info label="Geändert" value={formatDateTime(doc.updated_at)} />
            </CardContent>
          </Card>

          <Collapsible title="Erkannter Text" open={findIn === 'text' && !!activeQuery}>
            <pre className="max-h-96 overflow-auto text-xs whitespace-pre-wrap">
              {!doc.ocr_text ? (
                'Kein Text vorhanden.'
              ) : findIn !== 'text' ? (
                doc.ocr_text
              ) : (
                <FindText ref={findHandle} text={doc.ocr_text} query={activeQuery} onResult={setFindResult} />
              )}
            </pre>
          </Collapsible>
          {doc.classifier_response && (
            <Collapsible title="Antwort des Klassifikators">
              <pre className="max-h-96 overflow-auto text-xs whitespace-pre-wrap">{doc.classifier_response}</pre>
            </Collapsible>
          )}
        </aside>
      </div>

      <ScanDialog open={scanOpen} onOpenChange={setScanOpen} appendTo={doc} />
      <MergeDialog open={mergeOpen} onOpenChange={setMergeOpen} target={doc} />
      <ConfirmTrash
        id={confirmDelete ? id : null}
        title={doc.title}
        onOpenChange={setConfirmDelete}
        onDone={() => navigate('/documents')}
      />
    </div>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      {children}
    </div>
  )
}

function Info({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex gap-2">
      <span className="w-24 shrink-0">{label}</span>
      <span className="break-all text-foreground">{value}</span>
    </div>
  )
}

function Collapsible({ title, open, children }: { title: string; open?: boolean; children: React.ReactNode }) {
  return (
    <details open={open} className="group rounded-xl border bg-card p-4 shadow-xs">
      <summary className="cursor-pointer text-sm font-medium select-none">{title}</summary>
      <div className="mt-3">{children}</div>
    </details>
  )
}

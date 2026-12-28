import { useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight, FileCheck, Loader2, RefreshCw, ScanLine, X } from 'lucide-react'
import { toast } from 'sonner'
import type { ScanCapabilities, ScanDevice, ScanOptions, ScanPage } from '@shared/types'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { api, errorMessage, onEvent } from '@/lib/api'
import { reportImport } from '@/lib/import'
import { SignatureWarning } from './SignatureWarning'

type Source = 'platen' | 'adf' | 'adf-duplex'

const sourceOf = (o: ScanOptions): Source => (o.source === 'platen' ? 'platen' : o.duplex ? 'adf-duplex' : 'adf')

export function ScanDialog({
  open,
  onOpenChange,
  appendTo
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Adds the pages to this document instead of importing a new one. */
  appendTo?: { id: string; title: string }
}) {
  const failed = appendTo ? 'Hinzufügen fehlgeschlagen' : 'Import fehlgeschlagen'
  const [devices, setDevices] = useState<ScanDevice[]>([])
  const [searching, setSearching] = useState(false)
  const [deviceId, setDeviceId] = useState<string>('')
  const [caps, setCaps] = useState<ScanCapabilities | null>(null)
  const [capsError, setCapsError] = useState<string | null>(null)
  const [options, setOptions] = useState<ScanOptions>({ source: 'platen', duplex: false, color: 'color', resolution: 300 })
  const [address, setAddress] = useState('')
  const [probing, setProbing] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [finishing, setFinishing] = useState(false)
  const [progress, setProgress] = useState(0)
  const [pages, setPages] = useState<ScanPage[]>([])
  const [error, setError] = useState<string | null>(null)
  const busy = scanning || finishing

  const device = devices.find((d) => d.id === deviceId) ?? null

  const search = async (): Promise<void> => {
    setSearching(true)
    try {
      const [list, settings] = await Promise.all([api['scan:devices'](), api['settings:get']()])
      setDevices(list)
      setOptions(settings.scanOptions)
      setDeviceId((cur) => {
        if (list.some((d) => d.id === cur)) return cur
        const saved = settings.scanDevice?.id
        return list.find((d) => d.id === saved)?.id ?? list.find((d) => d.kind === 'escl')?.id ?? list[0]?.id ?? ''
      })
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setSearching(false)
    }
  }

  useEffect(() => {
    if (!open) return
    void search()
    api['scan:pages']().then(setPages, () => undefined)
  }, [open])

  useEffect(() => {
    setCaps(null)
    setCapsError(null)
    if (!device) return
    let stale = false
    api['scan:capabilities'](device)
      .then((c) => {
        if (stale) return
        setCaps(c)
        setOptions((o) => fitOptions(o, c))
      })
      .catch((err) => !stale && setCapsError(errorMessage(err)))
    return () => {
      stale = true
    }
  }, [device?.id])

  useEffect(() => onEvent('scan:progress', (p) => setProgress(p.pages)), [])

  const addManual = async (): Promise<void> => {
    setProbing(true)
    try {
      const d = await api['scan:probe'](address)
      setDevices((list) => [...list.filter((x) => x.id !== d.id), d])
      setDeviceId(d.id)
      setAddress('')
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setProbing(false)
    }
  }

  const acquire = async (): Promise<void> => {
    if (!device) return
    setScanning(true)
    setError(null)
    setProgress(pages.length)
    try {
      setPages(await api['scan:acquire'](device, options))
    } catch (err) {
      setError(`Scan fehlgeschlagen: ${errorMessage(err)}`)
      // pages delivered before the error are kept
      api['scan:pages']().then(setPages, () => undefined)
    } finally {
      setScanning(false)
    }
  }

  const finish = async (): Promise<void> => {
    setFinishing(true)
    setError(null)
    try {
      const result = await api['scan:finish'](appendTo?.id)
      if (result.status === 'error') {
        setError(`${failed}: ${result.error ?? 'unbekannter Fehler'}`)
        return
      }
      if (appendTo) toast.success('Seiten hinzugefügt', { description: 'Texterkennung läuft im Hintergrund' })
      else reportImport([result])
      setPages([])
      onOpenChange(false)
    } catch (err) {
      setError(`${failed}: ${errorMessage(err)}`)
    } finally {
      setFinishing(false)
    }
  }

  const discard = async (): Promise<void> => {
    await api['scan:discard']()
    setPages([])
  }

  const pageAction = (fn: Promise<ScanPage[]>): void => {
    fn.then(setPages, (err) => toast.error(errorMessage(err)))
  }

  const close = (v: boolean): void => {
    if (busy) return
    if (!v && pages.length) toast.info(`${pages.length} gescannte Seite${pages.length === 1 ? '' : 'n'} bleiben erhalten`)
    onOpenChange(v)
  }

  const setSource = (s: Source): void =>
    setOptions((o) => ({ ...o, source: s === 'platen' ? 'platen' : 'adf', duplex: s === 'adf-duplex' }))

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{appendTo ? 'Seiten hinzuscannen' : 'Scannen'}</DialogTitle>
          <DialogDescription>
            {appendTo
              ? `Die gescannten Seiten werden an „${appendTo.title}“ angehängt.`
              : 'Alle gescannten Seiten werden zusammen als ein PDF-Dokument importiert.'}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label>Scanner</Label>
            <div className="flex gap-2">
              <Select value={deviceId} onValueChange={setDeviceId} disabled={busy || !devices.length}>
                <SelectTrigger className="min-w-0 flex-1">
                  <SelectValue placeholder={searching ? 'Suche im Netzwerk …' : 'Kein Scanner gefunden'} />
                </SelectTrigger>
                <SelectContent>
                  {devices.map((d) => (
                    <SelectItem key={d.id} value={d.id}>
                      {d.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button variant="outline" size="icon" onClick={() => void search()} disabled={searching || busy} title="Erneut suchen">
                <RefreshCw className={searching ? 'animate-spin' : undefined} />
              </Button>
            </div>
            {capsError && <p className="text-xs text-destructive">{capsError}</p>}
          </div>

          <div className="space-y-1.5">
            <Label>Adresse manuell hinzufügen</Label>
            <div className="flex gap-2">
              <Input
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && address.trim() && void addManual()}
                placeholder="z. B. 192.168.1.20"
                disabled={busy}
              />
              <Button variant="outline" onClick={() => void addManual()} disabled={!address.trim() || probing || busy}>
                {probing ? <Loader2 className="animate-spin" /> : 'Prüfen'}
              </Button>
            </div>
          </div>

          {caps && (
            <div className="grid grid-cols-3 gap-3">
              <div className="space-y-1.5">
                <Label>Quelle</Label>
                <Select value={sourceOf(options)} onValueChange={(v) => setSource(v as Source)} disabled={busy}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {caps.platen && <SelectItem value="platen">Glas</SelectItem>}
                    {caps.adf && <SelectItem value="adf">Einzug</SelectItem>}
                    {caps.adf && caps.duplex && <SelectItem value="adf-duplex">Einzug beidseitig</SelectItem>}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Farbe</Label>
                <Select value={options.color} onValueChange={(v) => setOptions((o) => ({ ...o, color: v as ScanOptions['color'] }))} disabled={busy}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {caps.color && <SelectItem value="color">Farbe</SelectItem>}
                    {caps.gray && <SelectItem value="gray">Graustufen</SelectItem>}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Auflösung</Label>
                <Select
                  value={String(options.resolution)}
                  onValueChange={(v) => setOptions((o) => ({ ...o, resolution: Number(v) }))}
                  disabled={busy}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {caps.resolutions.map((r) => (
                      <SelectItem key={r} value={String(r)}>
                        {r} dpi
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          )}
        </div>

        {(pages.length > 0 || scanning) && (
          <div className="max-h-72 overflow-y-auto rounded-md border bg-muted/40 p-3">
            <ol className="grid grid-cols-4 gap-3">
              {pages.map((p, i) => (
                <li key={p.id} className="group relative">
                  <img src={p.preview} alt={`Seite ${i + 1}`} className="aspect-[1/1.414] w-full rounded border bg-white object-contain shadow-xs" />
                  <div className="mt-1 flex items-center justify-between text-xs text-muted-foreground">
                    <Button variant="ghost" size="icon" className="size-6" disabled={busy || i === 0} title="Nach vorne" onClick={() => pageAction(api['scan:movePage'](p.id, -1))}>
                      <ChevronLeft />
                    </Button>
                    <span>{i + 1}</span>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-6"
                      disabled={busy || i === pages.length - 1}
                      title="Nach hinten"
                      onClick={() => pageAction(api['scan:movePage'](p.id, 1))}
                    >
                      <ChevronRight />
                    </Button>
                  </div>
                  <Button
                    variant="destructive"
                    size="icon"
                    className="absolute top-1 right-1 size-6 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                    disabled={busy}
                    title="Seite entfernen"
                    onClick={() => pageAction(api['scan:removePage'](p.id))}
                  >
                    <X />
                  </Button>
                </li>
              ))}
              {scanning && (
                <li className="flex aspect-[1/1.414] flex-col items-center justify-center gap-2 rounded border border-dashed text-xs text-muted-foreground">
                  <Loader2 className="size-5 animate-spin" />
                  Seite {progress + 1} …
                </li>
              )}
            </ol>
          </div>
        )}

        {open && appendTo && <SignatureWarning ids={[appendTo.id]} />}

        {error && (
          <div role="alert" className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
            <p className="min-w-0 flex-1 break-words select-text">{error}</p>
            <Button variant="ghost" size="icon" className="size-6 shrink-0" title="Meldung schließen" onClick={() => setError(null)}>
              <X />
            </Button>
          </div>
        )}

        <DialogFooter className="sm:justify-between">
          <div>
            {pages.length > 0 && (
              <Button variant="ghost" onClick={() => void discard()} disabled={busy}>
                Verwerfen
              </Button>
            )}
          </div>
          <div className="flex flex-col-reverse gap-2 sm:flex-row">
            <Button variant={pages.length ? 'outline' : 'default'} onClick={() => void acquire()} disabled={!device || !caps || busy}>
              {scanning ? <Loader2 className="animate-spin" /> : <ScanLine />}
              {scanning ? 'Scanne …' : pages.length ? 'Weitere Seite scannen' : 'Scannen'}
            </Button>
            {pages.length > 0 && (
              <Button onClick={() => void finish()} disabled={busy}>
                {finishing ? <Loader2 className="animate-spin" /> : <FileCheck />}
                {appendTo ? 'Anhängen' : 'Fertig'} ({pages.length} Seite{pages.length === 1 ? '' : 'n'})
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Keeps saved options where the device supports them. */
function fitOptions(o: ScanOptions, c: ScanCapabilities): ScanOptions {
  const source = o.source === 'adf' && c.adf ? 'adf' : c.platen ? 'platen' : 'adf'
  const color = o.color === 'gray' && c.gray ? 'gray' : c.color ? 'color' : 'gray'
  const resolution = c.resolutions.includes(o.resolution)
    ? o.resolution
    : (c.resolutions.find((r) => r >= 300) ?? c.resolutions[c.resolutions.length - 1] ?? 300)
  return { source, duplex: source === 'adf' && o.duplex && c.duplex, color, resolution }
}

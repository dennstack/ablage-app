import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { createPortal } from 'react-dom'
import { ZoomIn, ZoomOut, MoveHorizontal } from 'lucide-react'
import { AnnotationMode } from 'pdfjs-dist'
import { EventBus, FindState, LinkTarget, PDFFindController, PDFLinkService, PDFViewer as Viewer } from 'pdfjs-dist/web/pdf_viewer.mjs'
import 'pdfjs-dist/web/pdf_viewer.css'
import { type Hit, queryWords } from '@shared/find'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/lib/api'
import { loadPdf } from '@/lib/pdfjs'
import type { FindHandle, FindResult } from './FindBar'
import { HitBoxes, scrollToHit } from './HitBoxes'

const FIT = 'page-width'

type PDFViewerOptions = ConstructorParameters<typeof Viewer>[0]

interface Instance {
  viewer: Viewer
  find: (query: string | string[], type?: 'again', previous?: boolean) => void
  close: () => void
}

export function PdfViewer({
  ref,
  url,
  query,
  hits,
  hitIndex,
  onResult
}: {
  ref?: Ref<FindHandle>
  url: string
  /** Searches the text layer; scans pass `hits` instead. */
  query: string
  hits: Hit[]
  hitIndex: number
  onResult: (r: FindResult) => void
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const instance = useRef<Instance | null>(null)
  const activeQuery = useRef<string | string[]>('')
  const [ready, setReady] = useState(false)
  const [layers, setLayers] = useState<HTMLDivElement[]>([])
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const container = containerRef.current!
    const abort = new AbortController()
    const { signal } = abort
    const eventBus = new EventBus()
    const linkService = new PDFLinkService({ eventBus, externalLinkTarget: LinkTarget.BLANK })
    const findController = new PDFFindController({ eventBus, linkService })
    // abortSignal is supported but missing in the pdf.js types
    const options: PDFViewerOptions & { abortSignal: AbortSignal } = {
      container,
      eventBus,
      linkService,
      findController,
      annotationMode: AnnotationMode.ENABLE,
      removePageBorders: true,
      abortSignal: signal
    }
    const viewer = new Viewer(options)
    linkService.setViewer(viewer)

    const find: Instance['find'] = (q, type, previous = false) => {
      activeQuery.current = q
      eventBus.dispatch('find', { type, query: q, highlightAll: true, findPrevious: previous })
    }
    instance.current = { viewer, find, close: () => eventBus.dispatch('findbarclose', {}) }

    let hitLayers: HTMLDivElement[] = []
    const report = ({ matchesCount }: { matchesCount: FindResult }): void => onResult({ ...matchesCount })
    eventBus.on('updatefindmatchescount', report)
    eventBus.on('updatefindcontrolstate', (e: { state: number; matchesCount: FindResult }) => {
      if (e.state === FindState.PENDING) return
      const q = activeQuery.current
      if (e.state === FindState.NOT_FOUND && typeof q === 'string' && queryWords(q).length > 1) find(queryWords(q))
      else report(e)
    })
    eventBus.on('pagesinit', () => {
      viewer.currentScaleValue = FIT
      hitLayers = Array.from({ length: viewer.pagesCount }, () => {
        const layer = document.createElement('div')
        layer.className = 'pointer-events-none absolute inset-0'
        return layer
      })
      setLayers(hitLayers)
      setReady(true)
    })
    // pdf.js clears the page element whenever it renders again
    eventBus.on('pagerendered', ({ pageNumber }: { pageNumber: number }) => {
      viewer.getPageView(pageNumber - 1)?.div.append(hitLayers[pageNumber - 1])
    })

    const resize = new ResizeObserver(() => {
      if (viewer.pdfDocument && viewer.currentScaleValue === FIT) viewer.currentScaleValue = FIT
    })
    resize.observe(container)
    container.addEventListener(
      'wheel',
      (e) => {
        if (!e.ctrlKey && !e.metaKey) return
        e.preventDefault()
        viewer.updateScale({ steps: e.deltaY < 0 ? 1 : -1, drawingDelay: 300, origin: [e.clientX, e.clientY] })
      },
      { passive: false, signal }
    )

    let task: ReturnType<typeof loadPdf> | undefined
    const load = async (): Promise<void> => {
      const res = await fetch(url, { signal })
      if (!res.ok) throw new Error('Datei nicht gefunden')
      const data = new Uint8Array(await res.arrayBuffer())
      if (signal.aborted) return
      task = loadPdf(data)
      const pdf = await task.promise
      if (signal.aborted) return
      linkService.setDocument(pdf)
      viewer.setDocument(pdf)
    }
    setError(null)
    load().catch((err) => {
      if (!signal.aborted) setError(errorMessage(err))
    })

    return () => {
      abort.abort()
      resize.disconnect()
      instance.current = null
      setReady(false)
      // pdf.js types omit null, which is the documented way to detach a document
      viewer.setDocument(null as never)
      linkService.setDocument(null as never)
      void task?.destroy()
    }
  }, [url, onResult])

  useEffect(() => {
    if (!ready) return
    if (query.trim()) instance.current?.find(query.trim())
    else instance.current?.close()
  }, [ready, query])

  useEffect(() => {
    const viewer = instance.current?.viewer
    if (!ready || !viewer || hits.length === 0) return
    // pages outside the render buffer have lost their layer
    layers.forEach((layer, i) => {
      if (!layer.isConnected) viewer.getPageView(i)?.div.append(layer)
    })
    scrollToHit(containerRef.current)
  }, [ready, layers, hits, hitIndex])

  useImperativeHandle(ref, () => ({ step: (delta) => instance.current?.find(activeQuery.current, 'again', delta < 0) }), [])

  if (error) return <p className="p-8 text-center text-sm text-destructive">PDF kann nicht angezeigt werden: {error}</p>

  return (
    <div className="relative h-full">
      <div ref={containerRef} tabIndex={0} className="absolute inset-0 overflow-auto outline-none">
        <div className="pdfViewer" />
      </div>
      {hits.length > 0 && layers.map((layer, i) => createPortal(<HitBoxes hits={hits} index={hitIndex} page={i} />, layer, i))}
      <div className="absolute right-6 bottom-4 z-10 flex rounded-md border bg-background shadow-md">
        <Button variant="ghost" size="icon" title="Verkleinern" onClick={() => instance.current?.viewer.decreaseScale()}>
          <ZoomOut />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          title="Seitenbreite"
          onClick={() => {
            if (instance.current) instance.current.viewer.currentScaleValue = FIT
          }}
        >
          <MoveHorizontal />
        </Button>
        <Button variant="ghost" size="icon" title="Vergrößern" onClick={() => instance.current?.viewer.increaseScale()}>
          <ZoomIn />
        </Button>
      </div>
    </div>
  )
}

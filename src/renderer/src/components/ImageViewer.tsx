import { useEffect, useRef, useState } from 'react'
import type { Hit } from '@shared/find'
import { HitBoxes, scrollToHit } from './HitBoxes'

export function ImageViewer({ url, title, hits, hitIndex }: { url: string; title: string; hits: Hit[]; hitIndex: number }) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    if (loaded) scrollToHit(containerRef.current)
  }, [loaded, hits, hitIndex])

  return (
    <div ref={containerRef} className="flex h-full items-start justify-center overflow-auto p-6">
      <div className="relative isolate max-w-full">
        <img src={url} alt={title} onLoad={() => setLoaded(true)} className="max-w-full shadow-md" />
        <HitBoxes hits={hits} index={hitIndex} page={0} />
      </div>
    </div>
  )
}

import type { Hit } from '@shared/find'

export function HitBoxes({ hits, index, page }: { hits: Hit[]; index: number; page: number }) {
  return hits.flatMap((hit, i) =>
    hit
      .filter((box) => box.page === page)
      .map((box, j) => (
        <div
          key={`${i}-${j}`}
          data-hit={i === index ? 'current' : 'other'}
          className={`pointer-events-none absolute rounded-xs mix-blend-multiply ${i === index ? 'bg-orange-400' : 'bg-yellow-300'}`}
          style={{ left: `${box.x * 100}%`, top: `${box.y * 100}%`, width: `${box.w * 100}%`, height: `${box.h * 100}%` }}
        />
      ))
  )
}

export function scrollToHit(container: HTMLElement | null): void {
  container?.querySelector('[data-hit="current"]')?.scrollIntoView({ block: 'center', inline: 'nearest' })
}

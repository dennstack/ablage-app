/** Half-open [start, end) offsets into the searched text. */
export type Match = [start: number, end: number]

function fold(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}

export function queryWords(query: string): string[] {
  return query.split(/\s+/).filter(Boolean)
}

/** Ignores case, diacritics and line breaks. Falls back to single words if the phrase does not occur. */
export function findMatches(text: string, query: string): Match[] {
  const words = queryWords(fold(query)).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  if (words.length === 0) return []

  let folded = ''
  const offsets: number[] = []
  let pos = 0
  for (const ch of text) {
    const f = fold(ch)
    for (let i = 0; i < f.length; i++) offsets.push(pos)
    folded += f
    pos += ch.length
  }
  offsets.push(text.length)

  const search = (pattern: string): Match[] =>
    [...folded.matchAll(new RegExp(pattern, 'g'))].map((m) => [offsets[m.index], offsets[m.index + m[0].length]])
  const phrase = search(words.join('\\s+'))
  if (phrase.length > 0 || words.length === 1) return phrase
  return search(words.sort((a, b) => b.length - a.length).join('|'))
}

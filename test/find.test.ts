import { describe, expect, it } from 'vitest'
import { findMatches, findWords, type WordBox } from '../src/shared/find'

const hits = (text: string, query: string): string[] => findMatches(text, query).map(([a, b]) => text.slice(a, b))

describe('findMatches', () => {
  it('ignores case and diacritics in both directions', () => {
    expect(hits('Herr MÜLLER, Frau Mu\u0308ller, Muller', 'müller')).toEqual(['MÜLLER', 'Mu\u0308ller', 'Muller'])
    expect(findMatches('ÄÖ Straße', 'strasse')).toEqual([])
    expect(findMatches('😀 Öl', 'ol')).toEqual([[3, 5]])
  })

  it('matches phrases across line breaks', () => {
    expect(hits('Offener\n  Betrag und Betrag', 'offener betrag')).toEqual(['Offener\n  Betrag'])
  })

  it('falls back to single words', () => {
    expect(hits('Betrag ist offen', 'offen betrag')).toEqual(['Betrag', 'offen'])
  })

  it('treats special characters literally', () => {
    expect(hits('1.234,50 € (netto) 1x234', '1.234')).toEqual(['1.234'])
    expect(hits('a (netto)', '(netto)')).toEqual(['(netto)'])
    expect(findMatches('abc', '  ')).toEqual([])
  })
})

describe('findWords', () => {
  const page = (...texts: string[]): WordBox[] => texts.map((text, i) => ({ text, x: i / 10, y: 0, w: 0.1, h: 0.02 }))
  const found = (pages: WordBox[][], query: string): string[][] => findWords(pages, query).map((h) => h.map((w) => `${w.page}:${w.text}`))

  it('returns the words a match touches', () => {
    const pages = [page('Der', 'Stromvertrag,', 'gilt'), page('Strom', 'Vertrag')]
    expect(found(pages, 'vertrag')).toEqual([['0:Stromvertrag,'], ['1:Vertrag']])
    expect(found(pages, 'gilt strom')).toEqual([['0:gilt', '1:Strom']])
    expect(found(pages, 'fehlt')).toEqual([])
    expect(found([[], []], 'x')).toEqual([])
  })

  it('reports several matches in one word', () => {
    expect(found([page('a', 'papa')], 'pa')).toEqual([['0:papa'], ['0:papa']])
  })
})

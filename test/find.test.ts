import { describe, expect, it } from 'vitest'
import { findMatches } from '../src/shared/find'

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

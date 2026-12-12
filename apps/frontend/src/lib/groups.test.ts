import { describe, expect, it } from 'vitest'
import { cleanSlug, isValidTopic, normalizeTopic, SLUG_PATTERN, suggestSlug } from './groups'

describe('suggestSlug', () => {
  it('writes a Ukrainian name in Latin letters', () => {
    expect(suggestSlug('Кіноклуб на Подолі')).toBe('kinoklub_na_podoli')
    expect(suggestSlug('Щоденник Юлії')).toBe('shchodennyk_iulii')
    expect(suggestSlug('Підземелля по суботах')).toBe('pidzemellia_po_subotakh')
  })

  it('keeps Latin letters and digits, joins the rest with one underscore', () => {
    expect(suggestSlug('  DnD — Kyiv 2026!  ')).toBe('dnd_kyiv_2026')
    expect(suggestSlug('Café Crème')).toBe('cafe_creme')
    expect(suggestSlug('Мʼята')).toBe('miata')
  })

  it('stays within the slug length and never ends with an underscore', () => {
    const slug = suggestSlug('Велика спільнота любителів настільних ігор міста Києва')
    expect(slug.length).toBeLessThanOrEqual(30)
    expect(slug).toMatch(SLUG_PATTERN)
    expect(slug.endsWith('_')).toBe(false)
  })

  it('gives nothing for a name with no letters or digits it can use', () => {
    expect(suggestSlug('🙂🙂')).toBe('')
  })
})

describe('cleanSlug', () => {
  it('lower-cases, turns spaces and dashes into underscores and drops the rest', () => {
    expect(cleanSlug('Kino Podil-2')).toBe('kino_podil_2')
    expect(cleanSlug('кіно')).toBe('')
    expect(cleanSlug('a'.repeat(40))).toHaveLength(30)
  })
})

describe('topics', () => {
  it('normalizes like the backend', () => {
    expect(normalizeTopic('  #Київ ')).toBe('київ')
  })

  it('takes letters of any script, digits, _ and -', () => {
    expect(isValidTopic('кіно')).toBe(true)
    expect(isValidTopic('sci-fi')).toBe(true)
    expect(isValidTopic('-kino')).toBe(false)
    expect(isValidTopic('два слова')).toBe(false)
    expect(isValidTopic('a'.repeat(31))).toBe(false)
  })
})

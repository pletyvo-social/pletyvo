import { describe, expect, it } from 'vitest'
import en from './locales/en.json'
import uk from './locales/uk.json'

/** Dotted keys of a nested object, plural suffixes dropped (Ukrainian has more forms). */
function keys(tree: object, prefix = ''): string[] {
  return Object.entries(tree).flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key
    return typeof value === 'object' && value !== null ? keys(value, path) : [path.replace(/_(one|few|many|other)$/, '')]
  })
}

const unique = (list: string[]) => [...new Set(list)].sort()

describe('locales', () => {
  it('en and uk have the same keys under messages', () => {
    expect(unique(keys(en.messages))).toEqual(unique(keys(uk.messages)))
  })

  it('the onboarding texts exist in both languages', () => {
    for (const locale of [en, uk]) {
      expect(locale.messages.setup.pointQuantum).toBeTruthy()
      expect(locale.messages.setup.how.algorithms).toContain('ML-KEM-768')
      expect(locale.messages.recovery.whereManager).toBeTruthy()
      // What the encryption can't do: a server that alters the app or hands out a fake key.
      expect(locale.messages.setup.how.limits).toBeTruthy()
      expect(locale.messages.step).toContain('{{step}}')
      expect(locale.messages.step).toContain('{{total}}')
    }
  })
})

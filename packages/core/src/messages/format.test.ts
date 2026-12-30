import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatSize, recipientOf } from './format'

describe('recipientOf', () => {
  it('reads a handle, the first @ optional', () => {
    expect(recipientOf(' olena@Hromada.org.ua ')).toBe('@olena@hromada.org.ua')
    expect(recipientOf('@dev@localhost:3102')).toBe('@dev@localhost:3102')
  })

  it('reads a username on this server', () => {
    expect(recipientOf('olena')).toBe('olena')
    expect(recipientOf('@olena')).toBe('olena')
  })

  it('leaves other text alone', () => {
    for (const text of ['', 'Олена Петренко', 'olena@', '@a@b@c.org', 'olena@hromada']) expect(recipientOf(text)).toBeNull()
  })
})

describe('formatSize', () => {
  it('picks a unit', () => {
    expect(formatSize(55, 'en')).toBe('55 bytes')
    expect(formatSize(55, 'uk')).toBe('55 байтів')
    expect(formatSize(1_250, 'en')).toBe('1.3 kB')
    expect(formatSize(25_000_000, 'en')).toBe('25 MB')
  })

  describe('on a phone whose Intl leaves the space out', () => {
    afterEach(() => vi.unstubAllGlobals())

    it('puts one between the number and the unit', () => {
      const format = vi.fn().mockReturnValueOnce('2,5МБ').mockReturnValueOnce('2.5MB').mockReturnValueOnce('5 байтів')
      vi.stubGlobal('Intl', { NumberFormat: class { format = format } })
      expect(formatSize(2_500_000, 'uk')).toBe('2,5\u00a0МБ')
      expect(formatSize(2_500_000, 'en')).toBe('2.5\u00a0MB')
      expect(formatSize(5, 'uk')).toBe('5 байтів')
    })
  })
})

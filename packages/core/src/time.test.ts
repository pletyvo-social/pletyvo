import { describe, expect, it } from 'vitest'
import { formatDaySeparator, formatListTime, formatRelative } from './time'

const NOW = new Date('2026-12-16T15:00:00Z')

describe('formatRelative', () => {
  const at = (iso: string, locale = 'en') => formatRelative(iso, locale, NOW.getTime())

  it('counts back from now, and gives the date after a week', () => {
    expect(at('2026-12-16T14:59:30Z')).toBe('now')
    expect(at('2026-12-16T14:45:00Z', 'uk')).toBe('15 хвилин тому')
    expect(at('2026-12-15T15:00:00Z')).toBe('yesterday')
    expect(at('2026-12-09T15:00:00Z', 'uk')).toBe('9 грудня')
  })

  it('takes a device whose clock is behind the server’s for right on time', () => {
    expect(at('2026-12-16T15:03:00Z')).toBe('now')
    expect(at('2026-12-17T15:00:00Z', 'uk')).toBe('зараз')
    expect(at('2027-01-20T15:00:00Z')).toBe('January 20')
  })
})

describe('formatListTime', () => {
  it('gives the time today, "yesterday", then a short date', () => {
    expect(formatListTime('2026-12-16T10:42:00Z', 'uk', NOW)).toBe('10:42')
    expect(formatListTime('2026-12-15T10:42:00Z', 'uk', NOW)).toBe('учора')
    expect(formatListTime('2026-12-15T10:42:00Z', 'en', NOW)).toBe('yesterday')
    expect(formatListTime('2026-12-09T10:42:00Z', 'uk', NOW)).toBe('9 груд.')
    expect(formatListTime('2025-12-09T10:42:00Z', 'en', NOW)).toBe('Dec 9, 2025')
  })
})

describe('formatDaySeparator', () => {
  it('says today and yesterday in words, other days as dates', () => {
    expect(formatDaySeparator('2026-12-16T08:00:00Z', 'uk', NOW)).toBe('Сьогодні')
    expect(formatDaySeparator('2026-12-15T08:00:00Z', 'en', NOW)).toBe('Yesterday')
    expect(formatDaySeparator('2026-12-09T08:00:00Z', 'uk', NOW)).toBe('9 грудня')
  })
})

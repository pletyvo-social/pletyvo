import { describe, expect, it } from 'vitest'
import { formatDaySeparator, formatListTime } from './time'

const NOW = new Date('2026-12-16T15:00:00Z')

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

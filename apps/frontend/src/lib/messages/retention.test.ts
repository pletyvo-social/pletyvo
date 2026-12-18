import { describe, expect, it } from 'vitest'
import { RETENTION_CHOICES, retentionMinutes, retentionParts } from './retention'

describe('retention values', () => {
  it('offers off, a day, a week, 30, 90 and 180 days, and a year', () => {
    expect(RETENTION_CHOICES).toEqual(['0', '1d', '7d', '30d', '90d', '180d', '365d'])
  })

  it('reads a value in minutes, and nothing that is no retention', () => {
    expect(retentionMinutes('0')).toBe(0)
    expect(retentionMinutes('30m')).toBe(30)
    expect(retentionMinutes('90d')).toBe(129_600)
    expect(retentionMinutes('1440m')).toBe(1440)
    for (const value of ['9m', '3h', '07d', '3651d', '', null]) expect(retentionMinutes(value)).toBeNull()
  })

  it('splits a value into what a sentence names: whole days as days', () => {
    expect(retentionParts('0')).toEqual({ unit: 'off', count: 0 })
    expect(retentionParts('90d')).toEqual({ unit: 'days', count: 90 })
    expect(retentionParts('30m')).toEqual({ unit: 'minutes', count: 30 })
    expect(retentionParts('1440m')).toEqual({ unit: 'days', count: 1 })
    expect(retentionParts('nonsense')).toBeNull()
  })
})

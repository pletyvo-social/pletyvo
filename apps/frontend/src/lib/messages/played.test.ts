import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clearSession } from '../session'
import { isPlayed, markPlayed } from './played'

/** The id of a message sent `ago` ms ago. */
const id = (ago: number, n = 0) => {
  const hex = (Date.now() - ago).toString(16).padStart(12, '0')
  return `${hex.slice(0, 8)}-${hex.slice(8)}-7000-8000-${String(n).padStart(12, '0')}`
}
const HOUR = 60 * 60 * 1000

describe('played round videos', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-12-29T12:00:00Z') })
    clearSession()
    return () => void vi.useRealTimers()
  })

  it('knows what was played, and counts what came a day before as played', () => {
    expect([isPlayed(id(HOUR)), isPlayed(id(25 * HOUR))]).toEqual([false, true])
    markPlayed(id(HOUR))
    expect([isPlayed(id(HOUR)), isPlayed(id(HOUR, 1))]).toEqual([true, false])
  })

  it('keeps the newest 500, older ones counting as played', () => {
    for (let n = 0; n < 502; n++) markPlayed(id(HOUR - n * 1000))
    const kept = JSON.parse(localStorage.getItem('pletyvo.playedRounds')!) as { ids: string[] }
    expect(kept.ids).toHaveLength(500)
    expect(isPlayed(id(HOUR))).toBe(true)
    expect(isPlayed(id(HOUR - 300_000))).toBe(true)
    expect(isPlayed(id(0))).toBe(false)
  })

  it('adds to what another tab has played', () => {
    markPlayed(id(HOUR))
    const theirs = JSON.parse(localStorage.getItem('pletyvo.playedRounds')!) as { ids: string[] }
    localStorage.setItem('pletyvo.playedRounds', JSON.stringify({ ...theirs, ids: [...theirs.ids, id(HOUR, 1)] }))
    markPlayed(id(HOUR, 2))
    expect([0, 1, 2].map((n) => isPlayed(id(HOUR, n)))).toEqual([true, true, true])
  })

  it('knows all that was played while storage takes nothing more', () => {
    markPlayed(id(HOUR))
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    markPlayed(id(HOUR, 1))
    markPlayed(id(HOUR, 2))
    full.mockRestore()
    expect([0, 1, 2].map((n) => isPlayed(id(HOUR, n)))).toEqual([true, true, true])
  })

  it('leaves nothing behind on sign-out, and survives broken storage', () => {
    markPlayed(id(HOUR))
    clearSession()
    expect(localStorage.getItem('pletyvo.playedRounds')).toBeNull()
    localStorage.setItem('pletyvo.playedRounds', '{')
    expect(isPlayed(id(HOUR))).toBe(false)
  })
})

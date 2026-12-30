import { clearSession } from '@pletyvo/api-client/session'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { showAppBadge } from './appBadge'

function badgeApi(answer = () => Promise.resolve()) {
  const setAppBadge = vi.fn(answer)
  const clearAppBadge = vi.fn(answer)
  vi.stubGlobal('navigator', { ...navigator, setAppBadge, clearAppBadge })
  return { setAppBadge, clearAppBadge }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('showAppBadge', () => {
  it('shows the count, and nothing for none', () => {
    const { setAppBadge, clearAppBadge } = badgeApi()
    showAppBadge(3)
    expect(setAppBadge).toHaveBeenCalledWith(3)
    showAppBadge(0)
    expect(clearAppBadge).toHaveBeenCalledOnce()
  })

  it("does nothing where there's no badge, and catches a refusal", () => {
    expect(() => showAppBadge(3)).not.toThrow()
    const refused = Promise.reject(new Error('NotAllowedError'))
    const caught = vi.spyOn(refused, 'catch')
    badgeApi(() => refused)
    showAppBadge(3)
    expect(caught).toHaveBeenCalledOnce()
  })
})

describe('signing out', () => {
  it("takes the last account's count off the icon", () => {
    const { clearAppBadge } = badgeApi()
    clearSession()
    expect(clearAppBadge).toHaveBeenCalledOnce()
  })
})

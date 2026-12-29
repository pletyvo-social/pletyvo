import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadInstance, rulesChanged } from './instance'

const INSTANCE = {
  name: 'Pletyvo',
  domain: 'pletyvo.example',
  registrationOpen: true,
  captcha: null,
  push: null,
  video: { maxBytes: 1000, maxSeconds: 60 },
  rules: ['Old.'],
}

afterEach(() => vi.unstubAllGlobals())

describe('rulesChanged', () => {
  it('leaves a load that fails to those who asked for it, and lets the next one through', async () => {
    let fail: (error: Error) => void = () => undefined
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise((_resolve, reject) => (fail = reject))),
    )
    const loading = loadInstance()
    rulesChanged(['New.'])
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled())
    fail(new TypeError('offline'))
    await expect(loading).rejects.toThrow()
    // Were the changed copy's failure left unhandled, Vitest would fail the run for it.
    await new Promise((resolve) => setTimeout(resolve, 20))

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify(INSTANCE))),
    )
    expect((await loadInstance()).rules).toEqual(['Old.'])
    rulesChanged(['New.'])
    expect((await loadInstance()).rules).toEqual(['New.'])
  })
})

import { tokenFor } from '@pletyvo/api-client/test/session'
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

/** The app as a page load starts it: nothing is known yet. */
async function pageLoad() {
  vi.resetModules()
  await import('@pletyvo/api-client/test/device')
  return { ...(await import('./instance')), ...(await import('@pletyvo/api-client/session')) }
}
const answering = (body: object) => {
  const fetch = vi.fn(async (_url: string) => new Response(JSON.stringify(body)))
  vi.stubGlobal('fetch', fetch)
  return fetch
}
/** Longer than anything that forgets at once takes. */
const aMoment = () => new Promise((resolve) => setTimeout(resolve, 10))

describe('loadInstance', () => {
  it('asks once in a page load, also when someone signs in, out, and in as another', async () => {
    const { loadInstance, signedIn, clearSession } = await pageLoad()
    const fetch = answering(INSTANCE)
    const [info] = await Promise.all([loadInstance(), loadInstance()])
    expect(info).toMatchObject({ name: 'Pletyvo', host: 'pletyvo.example', pushKey: null, rules: ['Old.'] })
    await aMoment()

    signedIn({ accessToken: tokenFor('olena'), expiresIn: 900 })
    await loadInstance()
    clearSession('signedOut')
    await loadInstance()
    signedIn({ accessToken: tokenFor('taras'), expiresIn: 900 })
    expect(await loadInstance()).toEqual(info)
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/api/v1/instance'])
  })

  it('asks again after a failure', async () => {
    const { loadInstance } = await pageLoad()
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')))
    await expect(loadInstance()).rejects.toThrow()
    answering(INSTANCE)
    expect((await loadInstance()).name).toBe('Pletyvo')
  })
})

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

  it('wins over an answer that was on its way', async () => {
    const { loadInstance, rulesChanged } = await pageLoad()
    let arrive!: (response: Response) => void
    vi.stubGlobal('fetch', vi.fn(() => new Promise((resolve) => (arrive = resolve))))
    const first = loadInstance()
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled())
    rulesChanged(['Newer.'])
    rulesChanged(['Newest.'])
    const second = loadInstance()
    arrive(new Response(JSON.stringify(INSTANCE)))
    await first
    expect((await second).rules).toEqual(['Newest.'])
    expect((await loadInstance()).rules).toEqual(['Newest.'])
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('asks for nothing by itself, and leaves the next answer as it is', async () => {
    const { loadInstance, rulesChanged } = await pageLoad()
    const fetch = answering(INSTANCE)
    rulesChanged(['Mine.'])
    await aMoment()
    expect(fetch).not.toHaveBeenCalled()
    expect((await loadInstance()).rules).toEqual(['Old.'])
  })
})

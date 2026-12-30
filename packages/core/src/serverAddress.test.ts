import { api } from '@pletyvo/api-client/api'
import { setPlatform } from '@pletyvo/api-client/platform'
import { clearSession, signedIn } from '@pletyvo/api-client/session'
import { device } from '@pletyvo/api-client/test/device'
import { tokenFor } from '@pletyvo/api-client/test/session'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadInstance } from './instance'
import { checkServer, serverAddress } from './serverAddress'

describe('serverAddress', () => {
  it.each([
    ['example.org', 'https://example.org'],
    ['Example.org', 'https://example.org'],
    [' example.org ', 'https://example.org'],
    ['https://example.org/feed', 'https://example.org'],
    ['example.org/u/olena?x=1#y', 'https://example.org'],
    ['@olena@example.org', 'https://example.org'],
    ['olena@example.org', 'https://example.org'],
    ['example.org:8443', 'https://example.org:8443'],
    // A phone's keyboard makes a dot of two spaces.
    ['example.org. ', 'https://example.org'],
  ])('reads an address as people type it: %s', (typed, address) => {
    expect(serverAddress(typed, false)).toBe(address)
  })

  it.each(['', '   ', 'exam ple.org', 'http://example.org', 'ftp://example.org', 'ftp:', 'плетиво', 'https://', '.', '@'])(
    'finds none in "%s"',
    (typed) => {
      expect(serverAddress(typed, false)).toBeNull()
    },
  )

  it('shows look-alike letters for what they are', () => {
    // The last letter of the name is a Cyrillic one.
    expect(serverAddress('pletyv\u043e.net.ua', false)).toBe('https://xn--pletyv-1qf.net.ua')
    expect(serverAddress('плетиво.укр', false)).toBe('https://xn--b1afjksbx.xn--j1amh')
  })

  it('takes a server without https only in a build made for that', () => {
    expect(serverAddress('http://localhost:3000', false)).toBeNull()
    expect(serverAddress('http://localhost:3000', true)).toBe('http://localhost:3000')
    expect(serverAddress('example.org', true)).toBe('https://example.org')
  })
})

describe('checkServer', () => {
  const INSTANCE = {
    name: 'Плетиво',
    domain: 'b.example',
    apiLevel: 1,
    registrationOpen: true,
    captcha: null,
    push: null,
    video: { maxBytes: 1000, maxSeconds: 60 },
    rules: ['Be kind.'],
  }

  beforeEach(() => setPlatform({ ...device.platform, server: () => 'https://a.example' }))
  afterEach(() => {
    clearSession()
    setPlatform(device.platform)
    vi.unstubAllGlobals()
  })

  /** Answers each address; gives the requests made. */
  function serving(answers: Record<string, Response | Error>) {
    const fetch = vi.fn(async (url: string, _init: RequestInit) => {
      const answer = answers[url] ?? new Error(`Nobody at ${url}`)
      if (answer instanceof Error) throw answer
      return answer.clone()
    })
    vi.stubGlobal('fetch', fetch)
    return fetch
  }
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

  it('says what the server says about itself', async () => {
    serving({ 'https://b.example/api/v1/instance': json(INSTANCE) })
    expect(await checkServer('https://b.example')).toMatchObject({
      ok: true,
      address: 'https://b.example',
      info: { name: 'Плетиво', host: 'b.example', apiLevel: 1, rules: ['Be kind.'] },
    })
  })

  it("asks without the sign-in of the app's own server", async () => {
    signedIn({ accessToken: tokenFor('olena'), expiresIn: 900 })
    const fetch = serving({ 'https://b.example/api/v1/instance': json(INSTANCE) })
    await checkServer('https://b.example')
    expect(fetch).toHaveBeenCalledOnce()
    expect(fetch.mock.calls[0][1].headers).not.toHaveProperty('Authorization')
  })

  it('leaves the answer for the pages that need it once the app has turned there', async () => {
    const fetch = serving({ 'https://b.example/api/v1/instance': json(INSTANCE) })
    await checkServer('https://b.example')
    setPlatform({ ...device.platform, server: () => 'https://b.example' })
    // Longer than anything that forgets at once takes.
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect((await loadInstance()).name).toBe('Плетиво')
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('asks anew each time: the server may have been updated meanwhile', async () => {
    const { apiLevel: _, ...old } = INSTANCE
    serving({ 'https://b.example/api/v1/instance': json(old) })
    expect(await checkServer('https://b.example')).toEqual({ ok: false, why: 'tooOld' })
    serving({ 'https://b.example/api/v1/instance': json(INSTANCE) })
    expect(await checkServer('https://b.example')).toMatchObject({ ok: true })
  })

  it.each([
    ['nobody answers', new TypeError('offline')],
    ['its proxy says that it is down', new Response('<h1>502</h1>', { status: 502 })],
    ['it takes no more requests for now', json({ statusCode: 429, errorCode: 'TOO_MANY_REQUESTS', message: 'Wait.' }, 429)],
  ])('is unreachable when %s', async (_, answer) => {
    serving({ 'https://b.example/api/v1/instance': answer })
    expect(await checkServer('https://b.example')).toEqual({ ok: false, why: 'unreachable' })
  })

  it.each([
    ['there is no such page', new Response('<h1>404</h1>', { status: 404 })],
    ['every address has the same page', new Response('<!doctype html><p>Welcome')],
    ["it is another network's", json({ uri: 'b.example', title: 'Mastodon', version: '4.5.0' })],
  ])('is no Pletyvo server when %s', async (_, answer) => {
    serving({ 'https://b.example/api/v1/instance': answer })
    expect(await checkServer('https://b.example')).toEqual({ ok: false, why: 'notPletyvo' })
  })

  it('turns to the name that the server has for itself', async () => {
    serving({ 'https://www.b.example/api/v1/instance': json(INSTANCE), 'https://b.example/api/v1/instance': json(INSTANCE) })
    expect(await checkServer('https://www.b.example')).toMatchObject({ ok: true, address: 'https://b.example' })
  })

  it('never takes a server for the one that it says it is', async () => {
    const real = { ...INSTANCE, name: 'The real one' }
    serving({ 'https://liar.example/api/v1/instance': json({ ...INSTANCE, name: 'Lies' }), 'https://b.example/api/v1/instance': json(real) })
    expect(await checkServer('https://liar.example')).toMatchObject({ ok: true, address: 'https://b.example', info: { name: 'The real one' } })

    serving({ 'https://liar.example/api/v1/instance': json({ ...INSTANCE, domain: 'other.example' }), 'https://other.example/api/v1/instance': json(INSTANCE) })
    expect(await checkServer('https://liar.example')).toEqual({ ok: false, why: 'notPletyvo' })
  })

  it("keeps the app on its own server until it is told to turn", async () => {
    const fetch = serving({ 'https://b.example/api/v1/instance': json(INSTANCE), 'https://a.example/api/v1/instance': json({ ...INSTANCE, domain: 'a.example' }) })
    await checkServer('https://b.example')
    await api('/instance', { auth: false })
    expect(fetch.mock.calls.at(-1)?.[0]).toBe('https://a.example/api/v1/instance')
  })
})

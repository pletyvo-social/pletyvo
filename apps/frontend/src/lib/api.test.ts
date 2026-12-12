import { afterEach, describe, expect, it, vi } from 'vitest'
import { tokenFor } from '../test/session'
import { api, refreshSession } from './api'
import { accessToken, clearSession, signedIn } from './session'

const OLENA = '0193a1c2-7d4e-7000-8000-000000000001'
const TARAS = '0193a1c2-7d4e-7000-8000-000000000002'

const json = (body: unknown, status = 200) => () => new Response(JSON.stringify(body), { status })
/** The refresh cookie as the last sign-in, in any tab, left it: signed in as `sub`. */
const refreshAs = (sub: string, expiresIn = 900) => json({ accessToken: tokenFor(sub), expiresIn })

/** A server that answers by path; gives what reached it, and the tokens sent. */
function server(answers: Record<string, () => Response>) {
  const fetch = vi.fn(async (url: string, _init: RequestInit) => answers[url.replace('/api/v1', '')]())
  vi.stubGlobal('fetch', fetch)
  return {
    requests: () => fetch.mock.calls.map(([url, init]) => `${init.method} ${url.replace('/api/v1', '')}`),
    tokens: () => fetch.mock.calls.map(([, init]) => (init.headers as Record<string, string>).Authorization),
  }
}

/** Olena signed in here; her token has expired, so the next request refreshes. */
const olenaSignedIn = () => signedIn({ accessToken: tokenFor(OLENA), expiresIn: 0 })
const changed = { code: 'ACCOUNT_CHANGED' }
const refused = json({ errorCode: 'UNAUTHORIZED', message: 'Sign in.' }, 401)

afterEach(() => {
  clearSession()
  vi.unstubAllGlobals()
})

describe('api: the account a tab is for', () => {
  it('is the one the first refresh brings when none is known yet, and stays', async () => {
    // A reload: no token yet. Taras's first token expires at once, so the next request refreshes.
    const refreshes = [refreshAs(TARAS, 0), refreshAs(OLENA)]
    const { requests } = server({ '/auth/refresh': () => refreshes.shift()!(), '/groups/mine': json({ items: [] }) })
    await expect(api('/groups/mine')).resolves.toEqual({ items: [] })
    await expect(api('/groups/mine')).rejects.toMatchObject(changed)
    expect(requests()).toEqual(['POST /auth/refresh', 'GET /groups/mine', 'POST /auth/refresh'])
  })

  it('sends with the fresh token when the refresh brings the same account', async () => {
    olenaSignedIn()
    const { requests, tokens } = server({ '/auth/refresh': refreshAs(OLENA), '/groups': json({ slug: 'kino' }) })
    await expect(api('/groups', { method: 'POST', body: { slug: 'kino' } })).resolves.toEqual({ slug: 'kino' })
    expect(requests()).toEqual(['POST /auth/refresh', 'POST /groups'])
    expect(tokens()[1]).toBe(`Bearer ${tokenFor(OLENA)}`)
  })
})

describe('api after a sign-in as another account in another tab', () => {
  it('sends nothing when the refresh before sending brings that account', async () => {
    olenaSignedIn()
    const { requests } = server({ '/auth/refresh': refreshAs(TARAS), '/groups': json({ slug: 'kino' }) })
    await expect(api('/groups', { method: 'POST', body: { slug: 'kino' } })).rejects.toMatchObject(changed)
    expect(requests()).toEqual(['POST /auth/refresh'])
  })

  it('does not repeat a refused request as that account', async () => {
    signedIn({ accessToken: tokenFor(OLENA), expiresIn: 900 })
    const { requests } = server({
      '/groups/kino': json({ errorCode: 'UNAUTHORIZED', message: 'Sign in.' }, 401),
      '/auth/refresh': refreshAs(TARAS),
    })
    await expect(api('/groups/kino', { method: 'PATCH', body: { name: 'Кіно' } })).rejects.toMatchObject(changed)
    expect(requests()).toEqual(['PATCH /groups/kino', 'POST /auth/refresh'])
  })

  it('keeps no token after a refused request whose refresh brings that account, though it was still good', async () => {
    signedIn({ accessToken: tokenFor(OLENA), expiresIn: 900 })
    const { requests } = server({ '/groups/kino': refused, '/auth/refresh': refreshAs(TARAS), '/groups/mine': json({ items: [] }) })
    await expect(api('/groups/kino')).rejects.toMatchObject(changed)
    // What the live notifications stream asks for, and every later request.
    expect(accessToken()).toBeNull()
    await expect(api('/groups/mine')).rejects.toMatchObject(changed)
    expect(requests()).toEqual(['GET /groups/kino', 'POST /auth/refresh'])
  })

  it('hands out no token after that, and does not spend the refresh cookie again', async () => {
    olenaSignedIn()
    const { requests } = server({ '/auth/refresh': refreshAs(TARAS), '/groups/mine': json({ items: [] }) })
    await expect(api('/groups/mine')).rejects.toMatchObject(changed)
    // What the live notifications stream asks for, and every later request.
    expect(accessToken()).toBeNull()
    await expect(refreshSession()).rejects.toMatchObject(changed)
    await expect(api('/groups/mine')).rejects.toMatchObject(changed)
    expect(requests()).toEqual(['POST /auth/refresh'])
  })

  it('sends again once someone signs in here', async () => {
    olenaSignedIn()
    const { requests, tokens } = server({ '/auth/refresh': refreshAs(TARAS), '/groups/mine': json({ items: [] }) })
    await expect(api('/groups/mine')).rejects.toMatchObject(changed)
    signedIn({ accessToken: tokenFor(TARAS), expiresIn: 900 })
    await expect(api('/groups/mine')).resolves.toEqual({ items: [] })
    expect(requests()).toEqual(['POST /auth/refresh', 'GET /groups/mine'])
    expect(tokens()[1]).toBe(`Bearer ${tokenFor(TARAS)}`)
  })

  it('takes that account after this tab was signed out', async () => {
    olenaSignedIn()
    clearSession()
    const { requests } = server({ '/auth/refresh': refreshAs(TARAS), '/groups/mine': json({ items: [] }) })
    await expect(api('/groups/mine')).resolves.toEqual({ items: [] })
    expect(requests()).toEqual(['POST /auth/refresh', 'GET /groups/mine'])
  })
})

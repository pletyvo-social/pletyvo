import { afterEach, describe, expect, it, vi } from 'vitest'
import { device } from './test/device'
import { tokenFor } from './test/session'
import { api, refreshSession, register, signIn } from './api'
import { setPlatform } from './platform'
import { accessToken, clearSession, onSignedOut, signedIn, switchedAccount } from './session'

const OLENA = '0193a1c2-7d4e-7000-8000-000000000001'
const TARAS = '0193a1c2-7d4e-7000-8000-000000000002'

const json = (body: unknown, status = 200) => () => new Response(JSON.stringify(body), { status })
/** The refresh cookie as the last sign-in, in any tab, left it: signed in as `sub`. */
const refreshAs = (sub: string, expiresIn = 900) => json({ accessToken: tokenFor(sub), expiresIn })

/** An answer the server holds back until the test gives it: `answer(json(...))`. */
function held() {
  let answer!: (respond: () => Response) => void
  const answered = new Promise<() => Response>((resolve) => (answer = resolve))
  return { reply: async () => (await answered)(), answer }
}

/** A server that answers by path; gives what reached it, and the tokens sent. */
function server(answers: Record<string, () => Response | Promise<Response>>) {
  const fetch = vi.fn(async (url: string, _init: RequestInit) => answers[url.replace('/api/v1', '')]())
  vi.stubGlobal('fetch', fetch)
  return {
    requests: () => fetch.mock.calls.map(([url, init]) => `${init.method} ${url.replace('/api/v1', '')}`),
    tokens: () => fetch.mock.calls.map(([, init]) => (init.headers as Record<string, string>).Authorization),
  }
}

/**
 * Turns as a browser's Web Locks give them: one at a time, in the order
 * asked, and never at once. The test's `afterEach` takes them away.
 */
function webLocks() {
  let last: Promise<unknown> = Promise.resolve()
  const alone = <T>(_name: string, work: () => Promise<T>) => {
    const run = last.then(work)
    last = run.catch(() => {})
    return run
  }
  setPlatform({ ...device.platform, alone })
}

/** Lets everything already due run: fetches, lock grants, timers set for now. */
const settle = () => new Promise((resolve) => setTimeout(resolve))

/** Olena signed in here; her token has expired, so the next request refreshes. */
const olenaSignedIn = () => signedIn({ accessToken: tokenFor(OLENA), expiresIn: 0 })
const changed = { code: 'ACCOUNT_CHANGED' }
const ended = { code: 'SESSION_ENDED' }
const refused = json({ errorCode: 'UNAUTHORIZED', message: 'Sign in.' }, 401)

afterEach(() => {
  clearSession()
  vi.unstubAllGlobals()
  setPlatform(device.platform)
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

describe('api across a sign-out and a sign-in here', () => {
  it('keeps nothing from a refresh that ends after them, and refreshes for the new account', async () => {
    olenaSignedIn()
    const stale = held()
    const refreshes = [stale.reply, refreshAs(TARAS)]
    const { requests, tokens } = server({ '/auth/refresh': () => refreshes.shift()!(), '/groups/mine': json({ items: [] }) })
    const before = api('/groups/mine')
    clearSession()
    // Taras's token expires at once, so his next request refreshes.
    signedIn({ accessToken: tokenFor(TARAS), expiresIn: 0 })
    stale.answer(refreshAs(OLENA))
    await expect(before).rejects.toMatchObject(ended)
    expect(switchedAccount()).toBe(false)
    await expect(api('/groups/mine')).resolves.toEqual({ items: [] })
    expect(requests()).toEqual(['POST /auth/refresh', 'POST /auth/refresh', 'GET /groups/mine'])
    expect(tokens()[2]).toBe(`Bearer ${tokenFor(TARAS)}`)
  })

  it('does not hand the new account a refresh from before them', async () => {
    olenaSignedIn()
    const stale = held()
    const refreshes = [stale.reply, refreshAs(TARAS)]
    const { tokens } = server({ '/auth/refresh': () => refreshes.shift()!(), '/groups/mine': json({ items: [] }) })
    const before = api('/groups/mine')
    clearSession()
    signedIn({ accessToken: tokenFor(TARAS), expiresIn: 0 })
    const after = api('/groups/mine')
    stale.answer(refreshAs(OLENA))
    await expect(after).resolves.toEqual({ items: [] })
    await expect(before).rejects.toMatchObject(ended)
    expect(tokens()[2]).toBe(`Bearer ${tokenFor(TARAS)}`)
    expect(accessToken()).toBe(tokenFor(TARAS))
  })

  it('does not sign the new account out when a refresh from before them finds that sign-in ended', async () => {
    olenaSignedIn()
    const stale = held()
    server({ '/auth/refresh': stale.reply })
    const before = api('/groups/mine')
    clearSession()
    signedIn({ accessToken: tokenFor(TARAS), expiresIn: 900 })
    const signedOut = vi.fn()
    const stopListening = onSignedOut(signedOut)
    stale.answer(json({ errorCode: 'SESSION_ENDED', message: 'Sign in again.' }, 401))
    await expect(before).rejects.toMatchObject(ended)
    stopListening()
    expect(signedOut).not.toHaveBeenCalled()
    expect(accessToken()).toBe(tokenFor(TARAS))
  })

  it('does not send a request refused before them again, as the new account', async () => {
    signedIn({ accessToken: tokenFor(OLENA), expiresIn: 900 })
    const create = held()
    const { requests, tokens } = server({ '/groups': create.reply, '/auth/refresh': refreshAs(TARAS) })
    const before = api('/groups', { method: 'POST', body: { slug: 'kino' } })
    clearSession()
    signedIn({ accessToken: tokenFor(TARAS), expiresIn: 900 })
    create.answer(refused)
    await expect(before).rejects.toMatchObject(ended)
    expect(requests()).toEqual(['POST /groups'])
    expect(tokens()).toEqual([`Bearer ${tokenFor(OLENA)}`])
  })
})

describe('signIn', () => {
  it('makes this tab the account signed in as', async () => {
    const { requests } = server({ '/auth/login': json({ accessToken: tokenFor(TARAS), expiresIn: 900 }) })
    await signIn('/auth/login', { email: 'taras@example.com', password: 'secret' })
    expect(accessToken()).toBe(tokenFor(TARAS))
    expect(requests()).toEqual(['POST /auth/login'])
  })

  it('waits for a refresh still running, so the cookie that refresh sets or clears does not land after its own', async () => {
    webLocks()
    olenaSignedIn()
    const stale = held()
    const { requests } = server({ '/auth/refresh': stale.reply, '/auth/login': json({ accessToken: tokenFor(TARAS), expiresIn: 900 }) })
    const before = api('/groups/mine')
    // Its refresh has the lock and is on its way when the tab signs out.
    await settle()
    clearSession()
    const signingIn = signIn('/auth/login', { email: 'taras@example.com', password: 'secret' })
    await settle()
    expect(requests()).toEqual(['POST /auth/refresh'])
    stale.answer(json({ errorCode: 'SESSION_ENDED', message: 'Sign in again.' }, 401))
    await signingIn
    await expect(before).rejects.toMatchObject(ended)
    expect(requests()).toEqual(['POST /auth/refresh', 'POST /auth/login'])
    expect(accessToken()).toBe(tokenFor(TARAS))
  })

  it('sends no refresh that waited for it, once it has signed in', async () => {
    webLocks()
    const login = held()
    const { requests } = server({ '/auth/login': login.reply, '/auth/refresh': refreshAs(TARAS) })
    const signingIn = signIn('/auth/login', { email: 'taras@example.com', password: 'secret' })
    await settle()
    // A request begun before the sign-in, with no token: its refresh waits for the lock.
    const before = api('/groups/mine')
    await settle()
    login.answer(json({ accessToken: tokenFor(TARAS), expiresIn: 900 }))
    await signingIn
    await expect(before).rejects.toMatchObject(ended)
    expect(requests()).toEqual(['POST /auth/login'])
    expect(accessToken()).toBe(tokenFor(TARAS))
  })
})

describe('register', () => {
  const pending = {
    signupId: 'AbCdEfGhIjKlMnOpQrStUv',
    email: 'taras@example.com',
    codeExpiresAt: '2026-12-18T10:10:00.000Z',
    resendAvailableAt: '2026-12-18T10:01:00.000Z',
    resendInSeconds: 60,
  }
  const details = { email: 'taras@example.com', password: 'secret12', username: 'taras' }

  it('signs in at once when the server needs no code', async () => {
    server({ '/auth/register': json({ accessToken: tokenFor(TARAS), expiresIn: 900 }, 201) })
    await expect(register(details)).resolves.toBeNull()
    expect(accessToken()).toBe(tokenFor(TARAS))
  })

  it('gives the pending sign-up, signed in as nobody, when the server mails a code', async () => {
    server({ '/auth/register': json(pending, 202) })
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
    await expect(register(details)).resolves.toEqual({ ...pending, resendAt: 1_060_000 })
    now.mockRestore()
    expect(accessToken()).toBeNull()
  })

  it('signs in with the emailed code', async () => {
    const { requests } = server({ '/auth/register/verify': json({ accessToken: tokenFor(TARAS), expiresIn: 900 }, 201) })
    await signIn('/auth/register/verify', { signupId: pending.signupId, code: '004213' })
    expect(accessToken()).toBe(tokenFor(TARAS))
    expect(requests()).toEqual(['POST /auth/register/verify'])
  })
})

describe('another server than the app talks to', () => {
  const asked = async (options: Parameters<typeof api>[1]) => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => json({})())
    vi.stubGlobal('fetch', fetch)
    signedIn({ accessToken: tokenFor(OLENA), expiresIn: 900 })
    await api('/instance', options)
    const [url, init] = fetch.mock.calls[0]
    return { url, token: (init.headers as Record<string, string>).Authorization }
  }

  it('is asked by its address, with no token', async () => {
    expect(await asked({ auth: false, server: 'https://b.example' })).toEqual({ url: 'https://b.example/api/v1/instance', token: undefined })
  })

  it('never gets the token of this one', async () => {
    expect(await asked({ server: 'https://b.example' })).toEqual({ url: '/api/v1/instance', token: `Bearer ${tokenFor(OLENA)}` })
  })
})

describe('a blocked account', () => {
  it('carries its block on the error of an ACCOUNT_BLOCKED answer', async () => {
    const block = { until: '2026-12-21T14:00:00.000Z', reason: 'Spam in comments' }
    server({
      '/auth/login': json({ statusCode: 403, errorCode: 'ACCOUNT_BLOCKED', message: 'Blocked.', block }, 403),
    })

    const error = await signIn('/auth/login', { email: 'o@example.com', password: 'secret-secret' }).catch((e: unknown) => e)

    expect(error).toMatchObject({ code: 'ACCOUNT_BLOCKED', block })
  })

  it('has no block on other errors', async () => {
    server({ '/auth/login': json({ statusCode: 401, errorCode: 'INVALID_CREDENTIALS', message: 'Wrong.' }, 401) })

    const error = await signIn('/auth/login', { email: 'o@example.com', password: 'secret-secret' }).catch((e: unknown) => e)

    expect(error).toMatchObject({ code: 'INVALID_CREDENTIALS', block: undefined })
  })
})

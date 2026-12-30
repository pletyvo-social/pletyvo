import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, refreshSession, register, resendSignupCode, signIn, signOut } from './api'
import { type KeptSignIn, platform, setPlatform } from './platform'
import { accessToken, clearSession, onSignedOut, signedIn } from './session'
import { openStream } from './stream'
import { device } from './test/device'
import { tokenFor } from './test/session'

/* The sign-in of the phone app, which keeps its refresh token itself (`Platform.signIn`). */

const SERVER = 'https://example.org'
const tokens = (refreshToken: string, expiresIn = 900) => ({ accessToken: tokenFor('olena'), expiresIn, refreshToken })
const ended = { errorCode: 'SESSION_ENDED', message: 'Sign in again.' }

/** What happened, in order: what the phone wrote down, and what was sent. */
let events: string[]

/** A phone that keeps `kept`. What it writes and reads can be made to fail. */
function phone(kept: KeptSignIn | null = null) {
  let attempts = 0
  const keeper = {
    app: 'ios/1.0.0',
    read: vi.fn(async () => kept),
    write: vi.fn(async (next: KeptSignIn | null) => {
      kept = next
      events.push(`kept ${next ? `${next.refreshToken} ${next.attempt}` : 'nothing'}`)
    }),
    newAttempt: () => `attempt${++attempts}`,
  }
  setPlatform({ ...device.platform, server: () => SERVER, signIn: keeper })
  return Object.assign(keeper, { kept: () => kept })
}

type Answer = [status: number, body?: unknown] | 'lost'

/** A server that gives these answers in turn, whatever is asked. */
function server(...answers: Answer[]) {
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const { refreshToken, attempt } = JSON.parse((init.body as string | undefined) ?? '{}') as Partial<KeptSignIn>
    const said = [refreshToken, attempt].filter(Boolean).join(' ')
    events.push(`${init.method ?? 'GET'} ${url.replace(`${SERVER}/api/v1`, '')}${said && ` ${said}`}`)
    const answer = answers.shift() ?? 'lost'
    if (answer === 'lost') throw new TypeError('Network request failed')
    return new Response(answer[1] === undefined ? null : JSON.stringify(answer[1]), { status: answer[0] })
  })
  vi.stubGlobal('fetch', fetch)
  return fetch
}

const over = vi.fn()
let unlisten: () => void

beforeEach(() => {
  events = []
  unlisten = onSignedOut(over)
})

afterEach(() => {
  unlisten()
  clearSession()
  over.mockClear()
  vi.unstubAllGlobals()
  setPlatform(device.platform)
})

describe('signing in on a phone', () => {
  it('keeps the token before anyone is signed in', async () => {
    const { write, kept } = phone()
    let release!: () => void
    const slow = new Promise<void>((resolve) => (release = resolve))
    const keep = write.getMockImplementation()!
    write.mockImplementation(async (next) => slow.then(() => keep(next)))
    server([200, tokens('first')])

    const signing = signIn('/auth/login', { email: 'olena@example.org', password: 'secret' })
    await vi.waitFor(() => expect(write).toHaveBeenCalled())
    expect(accessToken()).toBeNull()
    release()
    await signing
    expect(accessToken()).toBe(tokenFor('olena'))
    expect(kept()).toEqual({ refreshToken: 'first', attempt: null })
    expect(events).toEqual(['POST /auth/app/login', 'kept first null'])
  })

  it("ends a sign-in it can't keep", async () => {
    phone().write.mockRejectedValue(new Error('No room'))
    server([200, tokens('first')], [204])
    await expect(signIn('/auth/login', {})).rejects.toThrow('No room')
    expect(accessToken()).toBeNull()
    expect(events).toEqual(['POST /auth/app/login', 'POST /auth/app/logout first'])
  })

  it('waits for the emailed code, and keeps the token that it brings', async () => {
    const { kept } = phone()
    const pending = {
      signupId: 'one',
      email: 'olena@example.org',
      codeExpiresAt: '2026-12-30T12:10:00.000Z',
      resendAvailableAt: '2026-12-30T12:01:00.000Z',
      resendInSeconds: 60,
    }
    server([202, pending], [200, pending], [201, tokens('first')])
    await expect(register({ email: 'olena@example.org' })).resolves.toMatchObject(pending)
    expect(kept()).toBeNull()
    await expect(resendSignupCode({ signupId: 'one' })).resolves.toMatchObject(pending)
    await signIn('/auth/register/verify', { signupId: 'one', code: '123456' })
    expect(accessToken()).toBe(tokenFor('olena'))
    expect(events).toEqual([
      'POST /auth/app/register',
      'POST /auth/app/register/resend',
      'POST /auth/app/register/verify',
      'kept first null',
    ])
  })

  it('keeps the token of a sign-up that needs no code', async () => {
    const { kept } = phone()
    server([201, tokens('first')])
    await expect(register({})).resolves.toBeNull()
    expect(kept()).toEqual({ refreshToken: 'first', attempt: null })
    expect(accessToken()).toBe(tokenFor('olena'))
  })
})

describe('the next token on a phone', () => {
  it('writes the attempt down before it sends it, and then the token', async () => {
    phone({ refreshToken: 'first', attempt: null })
    server([200, tokens('second')])
    await expect(refreshSession()).resolves.toBe(tokenFor('olena'))
    expect(events).toEqual(['kept first attempt1', 'POST /auth/app/refresh first attempt1', 'kept second null'])
  })

  it('sends the same attempt after a lost answer', async () => {
    phone({ refreshToken: 'first', attempt: null })
    server('lost', [200, tokens('second')], [200, tokens('third')])
    await expect(refreshSession()).rejects.toMatchObject({ code: 'NETWORK_ERROR' })
    await refreshSession()
    await refreshSession()
    expect(events).toEqual([
      'kept first attempt1',
      'POST /auth/app/refresh first attempt1',
      'POST /auth/app/refresh first attempt1',
      'kept second null',
      'kept second attempt2',
      'POST /auth/app/refresh second attempt2',
      'kept third null',
    ])
    expect(over).not.toHaveBeenCalled()
  })

  it('sends it again after a restart', async () => {
    phone({ refreshToken: 'first', attempt: 'before' })
    server([200, tokens('second')])
    await refreshSession()
    expect(events).toEqual(['POST /auth/app/refresh first before', 'kept second null'])
  })

  it("stays signed in when the storage can't be read", async () => {
    phone({ refreshToken: 'first', attempt: null }).read.mockRejectedValue(new Error('Locked'))
    const fetch = server()
    await expect(refreshSession()).rejects.toThrow('Locked')
    expect(fetch).not.toHaveBeenCalled()
    expect(over).not.toHaveBeenCalled()
  })

  it("sends nothing while the attempt can't be written down", async () => {
    phone({ refreshToken: 'first', attempt: null }).write.mockRejectedValue(new Error('No room'))
    const fetch = server()
    await expect(refreshSession()).rejects.toThrow('No room')
    expect(fetch).not.toHaveBeenCalled()
    expect(over).not.toHaveBeenCalled()
  })

  it("stays signed in when the next token can't be written", async () => {
    const { write } = phone({ refreshToken: 'first', attempt: 'one' })
    server([200, tokens('second')], [200, tokens('second')])
    write.mockRejectedValueOnce(new Error('No room'))
    await expect(refreshSession()).resolves.toBe(tokenFor('olena'))
    await refreshSession()
    expect(events).toEqual(['POST /auth/app/refresh first one', 'POST /auth/app/refresh first one', 'kept second null'])
    expect(over).not.toHaveBeenCalled()
  })

  it('forgets a sign-in the server ended', async () => {
    const { kept } = phone({ refreshToken: 'first', attempt: 'one' })
    server([401, ended])
    await expect(refreshSession()).resolves.toBeNull()
    expect(kept()).toBeNull()
    expect(over).toHaveBeenCalledExactlyOnceWith('ended')
  })

  it('asks nobody when none is kept', async () => {
    phone()
    const fetch = server()
    await expect(refreshSession()).resolves.toBeNull()
    expect(fetch).not.toHaveBeenCalled()
    expect(over).toHaveBeenCalledExactlyOnceWith('ended')
  })
})

describe('an app that turns to another server', () => {
  it.each([
    ['a sign-in', () => signIn('/auth/login', {})],
    ['a sign-up', () => register({})],
    ['a refresh', () => refreshSession()],
  ])("keeps nothing of the first one's answer to %s", async (_, ask) => {
    const { kept } = phone({ refreshToken: 'first', attempt: 'one' })
    let turned = false
    setPlatform({ ...platform(), server: () => (turned ? 'https://other.example' : SERVER) })
    let answer!: (response: Response) => void
    vi.stubGlobal('fetch', () => new Promise<Response>((resolve) => (answer = resolve)))
    const asked = ask()
    await vi.waitFor(() => expect(answer).toBeDefined())
    turned = true
    answer(new Response(JSON.stringify(tokens('second'))))
    await asked.catch(() => undefined)
    expect(kept()?.refreshToken).not.toBe('second')
    expect(accessToken()).toBeNull()
  })
})

describe('signing out on a phone', () => {
  it('ends the sign-in with its token, then forgets it', async () => {
    phone({ refreshToken: 'first', attempt: null })
    signedIn({ accessToken: tokenFor('olena'), expiresIn: 900 })
    server([204])
    await signOut()
    expect(events).toEqual(['POST /auth/app/logout first', 'kept nothing'])
    expect(over).toHaveBeenCalledExactlyOnceWith('signedOut')
  })

  it("stays signed in when the server can't be reached", async () => {
    const { kept } = phone({ refreshToken: 'first', attempt: null })
    signedIn({ accessToken: tokenFor('olena'), expiresIn: 900 })
    server('lost')
    await expect(signOut()).rejects.toMatchObject({ code: 'NETWORK_ERROR' })
    expect(kept()).toEqual({ refreshToken: 'first', attempt: null })
    expect(accessToken()).toBe(tokenFor('olena'))
    expect(over).not.toHaveBeenCalled()
  })

  it("is over once the server ended it, also when the phone can't write", async () => {
    phone({ refreshToken: 'first', attempt: null }).write.mockRejectedValue(new Error('No room'))
    server([204])
    await signOut()
    expect(over).toHaveBeenCalledExactlyOnceWith('signedOut')
  })
})

describe('what every request says', () => {
  const sent = (fetch: ReturnType<typeof server>) =>
    fetch.mock.calls.map(([url, init]) => [
      url,
      init.credentials,
      (init.headers as Record<string, string>)['X-Pletyvo-App'],
    ])

  /** A sign-in, a request with its token, the live stream, and a sign-out. */
  async function everything() {
    const fetch = server([200, tokens('first')], [200, { items: [] }], [200, {}], [204])
    await signIn('/auth/login', {})
    await api('/groups/mine')
    const stream = openStream({ opened: () => undefined, heard: () => undefined })
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3))
    stream.close()
    await signOut()
    return sent(fetch)
  }

  it('on a phone: no cookies, and the app by its name where it signs in or out', async () => {
    phone()
    expect(await everything()).toEqual([
      [`${SERVER}/api/v1/auth/app/login`, 'omit', 'ios/1.0.0'],
      [`${SERVER}/api/v1/groups/mine`, 'omit', undefined],
      [`${SERVER}/api/v1/notifications/stream`, 'omit', undefined],
      [`${SERVER}/api/v1/auth/app/logout`, 'omit', 'ios/1.0.0'],
    ])
  })

  it('in a browser: what it said before there was an app', async () => {
    expect(await everything()).toEqual([
      ['/api/v1/auth/login', 'same-origin', undefined],
      ['/api/v1/groups/mine', 'same-origin', undefined],
      ['/api/v1/notifications/stream', 'same-origin', undefined],
      ['/api/v1/auth/logout', 'same-origin', undefined],
    ])
  })
})

import { api, errorText } from '@pletyvo/api-client/api'
import { afterEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import {
  applicationServerKey,
  currentSubscription,
  disablePush,
  enablePush,
  laterAnswer,
  madeWith,
  type PromptCheck,
  READY_MS,
  shouldPrompt,
} from './push'

vi.mock('@pletyvo/api-client/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('@pletyvo/api-client/api')>()), api: vi.fn() }))

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.UTC(2026, 11, 12)

const check = (over: Partial<PromptCheck> = {}): PromptCheck => ({
  publicKey: 'BPFU',
  supported: true,
  permission: 'default',
  iosTab: false,
  installOfferOpen: false,
  saved: null,
  now: NOW,
  ...over,
})

describe('shouldPrompt', () => {
  it('offers notifications once everything allows it', () => {
    expect(shouldPrompt(check())).toBe(true)
  })

  it("doesn't offer what can't work or was settled", () => {
    expect(shouldPrompt(check({ publicKey: null })), 'push off on the server').toBe(false)
    expect(shouldPrompt(check({ supported: false })), 'no Push API').toBe(false)
    expect(shouldPrompt(check({ permission: 'granted' })), 'already allowed').toBe(false)
    expect(shouldPrompt(check({ permission: 'denied' })), 'blocked').toBe(false)
    expect(shouldPrompt(check({ iosTab: true })), 'a Safari tab on iPhone').toBe(false)
    expect(shouldPrompt(check({ installOfferOpen: true })), 'the install offer comes first').toBe(false)
    expect(shouldPrompt(check({ saved: { answer: 'enabled', at: NOW - 400 * DAY, laters: 0 } }))).toBe(false)
    expect(shouldPrompt(check({ saved: { answer: 'denied', at: NOW - 400 * DAY, laters: 0 } }))).toBe(false)
  })

  it('asks again 30 days after one "Not now", never after a second', () => {
    const once = laterAnswer(null, NOW - 29 * DAY)
    expect(shouldPrompt(check({ saved: once }))).toBe(false)
    expect(shouldPrompt(check({ saved: laterAnswer(null, NOW - 31 * DAY) }))).toBe(true)
    const twice = laterAnswer(laterAnswer(null, NOW - 400 * DAY), NOW - 200 * DAY)
    expect(twice.laters).toBe(2)
    expect(shouldPrompt(check({ saved: twice }))).toBe(false)
  })
})

describe('applicationServerKey', () => {
  it('decodes the base64url public key to its 65 bytes', () => {
    const key = applicationServerKey(
      'BPFUBKQ0H9-ph7CxLe2K0hLna9i9CkJzzvOL1G0tGK_24oDp_3PuFnX3aNo5RgdePLDhb3_e-vc9kSL2FDcFO_8',
    )
    expect(key).toHaveLength(65)
    expect(key[0]).toBe(0x04)
    expect(key[64]).toBe(0xff)
  })
})

const KEY = 'BPFUBKQ0H9-ph7CxLe2K0hLna9i9CkJzzvOL1G0tGK_24oDp_3PuFnX3aNo5RgdePLDhb3_e-vc9kSL2FDcFO_8'

describe('madeWith', () => {
  const made = (key: ArrayBuffer | null) => ({ options: { applicationServerKey: key, userVisibleOnly: true } })

  it("tells a subscription made with the server's key from one made with an old key", () => {
    const key = applicationServerKey(KEY)
    expect(madeWith(made(key.buffer), KEY)).toBe(true)
    const old = new Uint8Array(key)
    old[1] ^= 1
    expect(madeWith(made(old.buffer), KEY)).toBe(false)
  })

  it("counts one whose browser doesn't tell its key as a match", () => {
    expect(madeWith(made(null), KEY)).toBe(true)
  })
})

describe('currentSubscription', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('answers at once where no service worker is registered, so signing out never waits', async () => {
    vi.stubGlobal('PushManager', class {})
    vi.stubGlobal('Notification', class {})
    // `ready` never settles without a worker.
    vi.stubGlobal('navigator', {
      ...navigator,
      serviceWorker: { ready: new Promise(() => {}), getRegistration: () => Promise.resolve(undefined) },
    })
    await expect(currentSubscription()).resolves.toBeNull()
    await expect(disablePush()).resolves.toBeUndefined()
  })
})

describe('enablePush', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.mocked(api).mockReset()
  })

  /** A browser that grants the permission, with `getRegistration()` and `ready` as given. */
  function browser(registration: unknown, ready: Promise<unknown>) {
    vi.stubGlobal('PushManager', class {})
    vi.stubGlobal('Notification', { requestPermission: () => Promise.resolve('granted') })
    vi.stubGlobal('navigator', { ...navigator, serviceWorker: { ready, getRegistration: () => Promise.resolve(registration) } })
  }

  it('fails with a message to reload where no service worker is registered, instead of waiting for ever', async () => {
    browser(undefined, new Promise(() => {}))
    const failure = await enablePush(KEY).catch((error: unknown) => error)
    expect(failure).toMatchObject({ code: 'NO_SERVICE_WORKER' })
    expect(errorText(failure)).toBe(i18n.t('notifications.noWorker'))
    expect(errorText(failure)).not.toBe('notifications.noWorker')
  })

  it('waits for a worker that is still installing, then subscribes', async () => {
    vi.useFakeTimers()
    let activate: (registration: unknown) => void = () => {}
    const subscription = { toJSON: () => ({ endpoint: 'https://push.example/1' }), unsubscribe: vi.fn() }
    const subscribe = vi.fn(() => Promise.resolve(subscription))
    const registration = { pushManager: { getSubscription: () => Promise.resolve(null), subscribe } }
    browser(registration, new Promise((resolve) => (activate = resolve)))
    vi.mocked(api).mockResolvedValue(undefined)

    const enabling = enablePush(KEY)
    await vi.advanceTimersByTimeAsync(READY_MS - 1)
    expect(subscribe).not.toHaveBeenCalled()
    activate(registration)
    await expect(enabling).resolves.toBe('granted')
    expect(subscribe).toHaveBeenCalledOnce()
    expect(api).toHaveBeenCalledWith('/auth/push-subscription', { method: 'POST', body: { endpoint: 'https://push.example/1' } })
    expect(vi.getTimerCount()).toBe(0)
  })

  it("says the browser couldn't reach its push service, as Brave does with Google's push service off", async () => {
    const subscribe = vi.fn(() => Promise.reject(new DOMException('Registration failed - push service error', 'AbortError')))
    const registration = { pushManager: { getSubscription: () => Promise.resolve(null), subscribe } }
    browser(registration, Promise.resolve(registration))

    const failure = await enablePush(KEY).catch((error: unknown) => error)
    expect(failure).toMatchObject({ code: 'PUSH_SERVICE_ERROR' })
    expect(errorText(failure)).toBe(i18n.t('notifications.pushService'))
    expect(errorText(failure)).not.toBe('notifications.pushService')
    expect(api).not.toHaveBeenCalled()
  })

  it('gives up on a worker whose install never finishes', async () => {
    vi.useFakeTimers()
    browser({}, new Promise(() => {}))
    const failure = enablePush(KEY).catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(READY_MS)
    await expect(failure).resolves.toMatchObject({ code: 'NO_SERVICE_WORKER' })
  })
})

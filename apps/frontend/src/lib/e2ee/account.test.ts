import { device } from '@pletyvo/api-client/test/device'
import type { OwnAccount } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { messageDevice } from '../../test/messageDevice'

const ACTOR = 'https://a.example/users/olena'

/** The server's copy of the person's account. */
let server: OwnAccount
const calls: string[] = []
/** What another device does right before this one's next write. */
let meanwhile: (() => void) | null = null
/** The next answer to `putAccount` is lost on its way back, after the server took it. */
let lostAnswer = false
const race = () => {
  const run = meanwhile
  meanwhile = null
  run?.()
}
/** The server's answer when another device was first: of the `ApiError` the code under test has (modules are reset per test). */
const conflict = async () => {
  const { ApiError } = await import('@pletyvo/api-client/api')
  return new ApiError(409, 'E2EE_KEY_VERSION_CONFLICT', 'Your encryption keys were changed on another device.')
}

vi.mock('../messages/api', () => ({
  ownAccount: vi.fn(async () => structuredClone(server)),
  putAccount: vi.fn(async (body: { record: OwnAccount['record']; recovery: OwnAccount['recovery']; replacesKeyVersion: number | null }) => {
    calls.push(`putAccount ${body.replacesKeyVersion}`)
    race()
    const current = server.record?.keyVersion ?? null
    if (current !== body.replacesKeyVersion) throw await conflict()
    server = { actor: ACTOR, record: body.record, recovery: body.recovery }
    if (lostAnswer) {
      lostAnswer = false
      throw new TypeError('Failed to fetch')
    }
    return {}
  }),
  putRecovery: vi.fn(async (body: { keyVersion: number; salt: string; bundle: string }) => {
    calls.push('putRecovery')
    race()
    if (server.record?.keyVersion !== body.keyVersion) throw await conflict()
    server = { ...server, recovery: { salt: body.salt, bundle: body.bundle } }
  }),
}))

const { roots } = messageDevice

/** Fresh modules (their state), as after a page load, on the same device. */
async function pageLoad(platform = device.platform) {
  vi.resetModules()
  const { setPlatform } = await import('@pletyvo/api-client/platform')
  const { setMessagePlatform } = await import('../messages/platform')
  setPlatform(platform)
  setMessagePlatform(messageDevice)
  return import('./account')
}

async function load() {
  const account = await pageLoad()
  await account.loadE2ee()
  return account
}

beforeEach(() => {
  server = { actor: ACTOR, record: null, recovery: null }
  calls.length = 0
  meanwhile = null
  lostAnswer = false
})

/** Keys of `keyVersion` another device made: what puts them on the server. */
async function otherDevice(keyVersion: number) {
  const { body } = await (await import('./device')).newAccount(ACTOR, keyVersion, keyVersion - 1 || null)
  return () => {
    server = { actor: ACTOR, record: body.record, recovery: body.recovery }
  }
}

/** The person signs out in another tab: every page loaded so far follows. */
const signOutElsewhere = () => device.otherTab.says('pletyvo:session', 'signedOut')

afterEach(signOutElsewhere)

describe('e2ee account', () => {
  it('turns messages on, shows the recovery key once, and is ready when it was typed back', async () => {
    const account = await load()
    expect(account.e2eeNow()).toEqual({ status: 'off', actor: ACTOR })
    await account.setUpMessages()
    const shown = account.e2eeNow()
    expect(shown.status).toBe('confirm')
    if (shown.status !== 'confirm') return
    expect(shown.recoveryKey).toMatch(/^([0-9A-Z]{4}-){13}[0-9A-Z]{4}$/)
    expect(server.record?.keyVersion).toBe(1)
    expect((await roots.read(ACTOR))?.recoveryConfirmed).toBe(false)
    // Nothing the server got holds the root or the recovery key.
    expect(JSON.stringify(server)).not.toContain(shown.recoveryKey)
    await account.recoveryKeySaved()
    expect(account.e2eeNow().status).toBe('ready')
    expect((await roots.read(ACTOR))?.recoveryConfirmed).toBe(true)
  })

  it('makes a new recovery key when the page was left before the last one was typed back', async () => {
    let account = await load()
    await account.setUpMessages()
    const first = account.e2eeNow()
    account = await load()
    const second = account.e2eeNow()
    expect(second.status).toBe('confirm')
    if (first.status !== 'confirm' || second.status !== 'confirm') return
    expect(second.reason).toBe('unconfirmed')
    expect(second.recoveryKey).not.toBe(first.recoveryKey)
    expect(calls).toEqual(['putAccount null', 'putRecovery'])
  })

  it('opens the keys on a new device with the recovery key, telling a typo from a wrong key', async () => {
    let account = await load()
    await account.setUpMessages()
    const shown = account.e2eeNow()
    if (shown.status !== 'confirm') throw new Error('no key shown')
    await account.recoveryKeySaved()
    // A new device: nothing kept here.
    signOutElsewhere()
    await new Promise((resolve) => setTimeout(resolve, 0))
    account = await load()
    expect(account.e2eeNow()).toMatchObject({ status: 'locked', replaced: false })
    await expect(account.recoverWith('not a key')).rejects.toMatchObject({ code: 'recovery_key_invalid' })
    const other = (await import('@pletyvo/e2ee')).formatRecoveryKey(new Uint8Array(32).fill(7))
    await expect(account.recoverWith(other)).rejects.toMatchObject({ code: 'recovery_key_wrong' })
    await account.recoverWith(shown.recoveryKey.toLowerCase().replaceAll('-', ' '))
    expect(account.e2eeNow().status).toBe('ready')
  })

  it('starts over with key version + 1, and a device holding the old root asks for the new key', async () => {
    let account = await load()
    await account.setUpMessages()
    await account.recoveryKeySaved()
    const oldRoot = (await roots.read(ACTOR))!
    await account.startOver()
    expect(server.record?.keyVersion).toBe(2)
    expect(calls).toContain('putAccount 1')
    await account.recoveryKeySaved()
    // Another device still holds version 1.
    await roots.write(oldRoot)
    account = await load()
    expect(account.e2eeNow()).toMatchObject({ status: 'locked', replaced: true })
    expect(await roots.read(ACTOR)).toBeNull()
  })

  it('changes the recovery key, keeping the keys', async () => {
    const account = await load()
    await account.setUpMessages()
    await account.recoveryKeySaved()
    const record = server.record
    await account.changeRecoveryKey()
    expect(account.e2eeNow()).toMatchObject({ status: 'confirm', reason: 'change' })
    expect(server.record).toEqual(record)
    await account.recoveryKeySaved()
    expect(account.e2eeNow().status).toBe('ready')
  })

  it('keeps the root when the answer to turning messages on is lost, and shows a new recovery key on the next load', async () => {
    let account = await load()
    lostAnswer = true
    await expect(account.setUpMessages()).rejects.toThrow('Failed to fetch')
    expect(server.record?.keyVersion).toBe(1)
    expect(await roots.read(ACTOR)).not.toBeNull()
    account = await load()
    expect(account.e2eeNow()).toMatchObject({ status: 'confirm', reason: 'unconfirmed' })
  })

  it('leads to the recovery key when another device turned messages on first', async () => {
    const account = await load()
    expect(account.e2eeNow().status).toBe('off')
    // Meanwhile, elsewhere:
    const other = await (await import('./device')).newAccount(ACTOR, 1, null)
    server = { actor: ACTOR, record: other.body.record, recovery: other.body.recovery }
    await account.setUpMessages()
    expect(account.e2eeNow()).toMatchObject({ status: 'locked', tookOver: true })
    expect(await roots.read(ACTOR)).toBeNull()
  })

  it('leads to the recovery key when another device turned messages on while this one did', async () => {
    const account = await load()
    meanwhile = await otherDevice(1)
    await account.setUpMessages()
    expect(account.e2eeNow()).toMatchObject({ status: 'locked', tookOver: true })
    expect(await roots.read(ACTOR)).toBeNull()
  })

  it.each([
    ['starts over', 'startOver'],
    ['changes the recovery key', 'changeRecoveryKey'],
  ] as const)('asks for the new recovery key when another device started over while this one %s', async (_, action) => {
    const account = await load()
    await account.setUpMessages()
    await account.recoveryKeySaved()
    meanwhile = await otherDevice(2)
    await account[action]()
    expect(account.e2eeNow()).toMatchObject({ status: 'locked', replaced: true })
  })

  it.each([
    ['opening the keys with the recovery key', 'recover'],
    ['turning messages on', 'setUp'],
    ['starting over', 'startOver'],
    ['changing the recovery key', 'change'],
  ] as const)('keeps nothing of %s when the person signs out meanwhile', async (_, step) => {
    let account = await load()
    let run: () => Promise<void>
    if (step === 'recover') {
      const other = await (await import('./device')).newAccount(ACTOR, 1, null)
      server = { actor: ACTOR, record: other.body.record, recovery: other.body.recovery }
      account = await load()
      run = () => account.recoverWith(other.recoveryKeyText)
    } else if (step === 'setUp') {
      run = () => account.setUpMessages()
    } else {
      await account.setUpMessages()
      await account.recoveryKeySaved()
      run = step === 'startOver' ? () => account.startOver() : () => account.changeRecoveryKey()
    }
    // The session module the code under test has (modules are reset per test).
    const { clearSession: signOut } = await import('@pletyvo/api-client/session')

    const running = run()
    signOut('signedOut')
    await running

    expect(account.e2eeNow()).toEqual({ status: 'loading' })
    await vi.waitFor(async () => expect(await roots.read(ACTOR)).toBeNull())
  })

  it('is read again when another tab changes it, but not while this one shows a recovery key', async () => {
    const account = await load()
    const { ownAccount } = await import('../messages/api')
    const heard = async () => {
      vi.mocked(ownAccount).mockClear()
      device.otherTab.says('pletyvo:e2ee', 'changed')
      await new Promise((resolve) => setTimeout(resolve, 50))
      return vi.mocked(ownAccount).mock.calls.length
    }
    expect(await heard()).toBe(1)
    await account.setUpMessages()
    const shown = account.e2eeNow()
    expect(shown.status).toBe('confirm')
    expect(await heard()).toBe(0)
    expect(account.e2eeNow()).toBe(shown)
  })

  it('waits for the other tab that shows a new recovery key', async () => {
    const first = await load()
    await first.setUpMessages()
    const account = await pageLoad({ ...device.platform, hold: async () => null })
    await account.loadE2ee()
    expect(account.e2eeNow()).toEqual({ status: 'confirmElsewhere' })
    expect(calls).toEqual(['putAccount null'])
  })

  it('is read once for all that show it, the first time one does', async () => {
    const { useE2ee, useE2eeNow } = await pageLoad()
    const { ownAccount } = await import('../messages/api')
    vi.mocked(ownAccount).mockClear()
    const { clearSession: signOut } = await import('@pletyvo/api-client/session')
    let shown: string[] = []
    const Menu = () => {
      shown[0] = useE2eeNow().status
      return null
    }
    const Page = ({ at }: { at: number }) => {
      shown[at] = useE2ee().status
      return null
    }
    const root = createRoot(document.createElement('div'))
    await act(async () => root.render(createElement(Menu)))
    expect([shown, vi.mocked(ownAccount).mock.calls.length]).toEqual([['loading'], 0])
    await act(async () => root.render([createElement(Menu, { key: 0 }), createElement(Page, { key: 1, at: 1 }), createElement(Page, { key: 2, at: 2 })]))
    await vi.waitFor(() => act(async () => expect(shown).toEqual(['off', 'off', 'off'])))
    expect(ownAccount).toHaveBeenCalledOnce()

    await act(async () => signOut('signedOut'))
    expect(shown).toEqual(['loading', 'loading', 'loading'])
    shown = []
    act(() => root.unmount())
  })

  it('removes the root from this device on sign-out', async () => {
    const account = await load()
    await account.setUpMessages()
    await account.recoveryKeySaved()
    const { clearSession: signOut } = await import('@pletyvo/api-client/session')
    signOut('signedOut')
    await vi.waitFor(async () => expect(await roots.read(ACTOR)).toBeNull())
  })
})

import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OwnAccount } from '../messages/api'
import { clearSession } from '../session'
import { readRoot, writeRoot } from './rootStore'

const ACTOR = 'https://a.example/users/olena'

/** The server's copy of the person's account. */
let server: OwnAccount
const calls: string[] = []
/** What another device does right before this one's next write. */
let meanwhile: (() => void) | null = null
const race = () => {
  const run = meanwhile
  meanwhile = null
  run?.()
}
/** The server's answer when another device was first: of the `ApiError` the code under test has (modules are reset per test). */
const conflict = async () => {
  const { ApiError } = await import('../api')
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
    return {}
  }),
  putRecovery: vi.fn(async (body: { keyVersion: number; salt: string; bundle: string }) => {
    calls.push('putRecovery')
    race()
    if (server.record?.keyVersion !== body.keyVersion) throw await conflict()
    server = { ...server, recovery: { salt: body.salt, bundle: body.bundle } }
  }),
}))

// A fresh module (its state) for each test, as after a page load.
async function load() {
  vi.resetModules()
  const account = await import('./account')
  await account.loadE2ee()
  return account
}

beforeEach(() => {
  server = { actor: ACTOR, record: null, recovery: null }
  calls.length = 0
  meanwhile = null
})

/** Keys of `keyVersion` another device made: what puts them on the server. */
async function otherDevice(keyVersion: number) {
  const { body } = await (await import('./device')).newAccount(ACTOR, keyVersion, keyVersion - 1 || null)
  return () => {
    server = { actor: ACTOR, record: body.record, recovery: body.recovery }
  }
}

afterEach(() => {
  clearSession('signedOut')
})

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
    expect((await readRoot(ACTOR))?.recoveryConfirmed).toBe(false)
    // Nothing the server got holds the root or the recovery key.
    expect(JSON.stringify(server)).not.toContain(shown.recoveryKey)
    await account.recoveryKeySaved()
    expect(account.e2eeNow().status).toBe('ready')
    expect((await readRoot(ACTOR))?.recoveryConfirmed).toBe(true)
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
    clearSession('signedOut')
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
    const oldRoot = (await readRoot(ACTOR))!
    await account.startOver()
    expect(server.record?.keyVersion).toBe(2)
    expect(calls).toContain('putAccount 1')
    await account.recoveryKeySaved()
    // Another device still holds version 1.
    await writeRoot(oldRoot)
    account = await load()
    expect(account.e2eeNow()).toMatchObject({ status: 'locked', replaced: true })
    expect(await readRoot(ACTOR)).toBeNull()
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

  it('leads to the recovery key when another device turned messages on first', async () => {
    const account = await load()
    expect(account.e2eeNow().status).toBe('off')
    // Meanwhile, elsewhere:
    const other = await (await import('./device')).newAccount(ACTOR, 1, null)
    server = { actor: ACTOR, record: other.body.record, recovery: other.body.recovery }
    await account.setUpMessages()
    expect(account.e2eeNow()).toMatchObject({ status: 'locked', tookOver: true })
    expect(await readRoot(ACTOR)).toBeNull()
  })

  it('leads to the recovery key when another device turned messages on while this one did', async () => {
    const account = await load()
    meanwhile = await otherDevice(1)
    await account.setUpMessages()
    expect(account.e2eeNow()).toMatchObject({ status: 'locked', tookOver: true })
    expect(await readRoot(ACTOR)).toBeNull()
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

  it('removes the root from this device on sign-out', async () => {
    const account = await load()
    await account.setUpMessages()
    await account.recoveryKeySaved()
    clearSession('signedOut')
    await vi.waitFor(async () => expect(await readRoot(ACTOR)).toBeNull())
  })
})

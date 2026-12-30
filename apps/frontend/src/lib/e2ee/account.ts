import { accountRecordFromJson, fromBase64Url, openRoot, parseRecoveryKey } from '@pletyvo/e2ee'
import type { OwnAccount } from '@pletyvo/types'
import { useEffect } from 'react'
import { createStore, useStore } from 'zustand'
import { ApiError } from '../api'
import { ownAccount, putAccount, putRecovery } from '../messages/api'
import { onSignedOut } from '../session'
import { Device, newAccount, sealUnderNewRecoveryKey, secretsFor } from './device'
import { confirmRecovery, readRoot, removeAllRoots, removeOtherRoots, removeRoot, writeRoot } from './rootStore'

/*
 * Whether encrypted messages are on for the person, on this device, and
 * the steps that turn them on: setup, a new device (the recovery key),
 * a new recovery key, and starting over. One state for the whole app.
 *
 * One tab at a time writes the root (a Web Lock); the others hear of it
 * (a BroadcastChannel) and read it again. A recovery key is shown once and
 * must be typed back in part before messages can be used: while one tab
 * shows it, it holds a second lock, and the others wait for it.
 */

export type ConfirmReason = 'setup' | 'change' | 'reset' | 'unconfirmed'

export type E2eeState =
  | { status: 'loading' }
  | { status: 'failed'; error: unknown }
  /** Never turned on. */
  | { status: 'off'; actor: string }
  /**
   * On, but this device holds no root: the recovery key opens it.
   * `replaced`: it held one, of keys another device has since replaced.
   * `tookOver`: another device turned messages on first, just now.
   */
  | { status: 'locked'; account: OwnAccount & { record: NonNullable<OwnAccount['record']> }; replaced: boolean; tookOver: boolean }
  /** A new recovery key, shown once, to be typed back in part. */
  | { status: 'confirm'; device: Device; recoveryKey: string; reason: ConfirmReason }
  /** Another tab shows a new recovery key: it must be confirmed there first. */
  | { status: 'confirmElsewhere' }
  | { status: 'ready'; device: Device }

const store = createStore<E2eeState>()(() => ({ status: 'loading' }))
/** Which load this is: an answer to an older one, or from before a sign-out, is dropped. */
let generation = 0
/** Which sign-in this is: a step begun before a sign-out writes and shows nothing after it. */
let session = 0
let started = false
/** Lets go of the confirm lock this tab holds, if it holds it. */
let releaseConfirm: (() => void) | null = null

const ROOT_LOCK = 'pletyvo:e2ee-root'
const CONFIRM_LOCK = 'pletyvo:e2ee-confirm'
const tabs = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('pletyvo:e2ee')

/** Where messages stand now (`useE2ee()` keeps a component up to date). */
export const e2eeNow = (): E2eeState => store.getState()

/** Whole, not merged: nothing of the state before stays, a recovery key above all. */
const set = (next: E2eeState) => store.setState(next, true)

/** The other tabs read the state again: the root, or the record, changed. */
function tell() {
  tabs?.postMessage('changed')
}

tabs?.addEventListener('message', () => {
  if (started && e2eeNow().status !== 'confirm') void loadE2ee()
})

/** Without Web Locks (an older browser, tests): one at a time in this tab. */
let rootQueue: Promise<unknown> = Promise.resolve()

function withRootLock<T>(work: () => Promise<T>): Promise<T> {
  if (navigator.locks) return navigator.locks.request(ROOT_LOCK, work)
  const run = rootQueue.then(work)
  rootQueue = run.catch(() => undefined)
  return run
}

/** Thrown where a step finds the person signed out since it began. */
class SignedOutMeanwhile extends Error {}

function stillSignedIn(asked: number) {
  if (asked !== session) throw new SignedOutMeanwhile()
}

/**
 * Takes the confirm lock for as long as this tab shows a recovery key.
 * False when another tab holds it.
 */
async function holdConfirmLock(): Promise<boolean> {
  if (releaseConfirm) return true
  if (!navigator.locks) {
    releaseConfirm = () => undefined
    return true
  }
  return new Promise<boolean>((resolve) => {
    void navigator.locks.request(CONFIRM_LOCK, { ifAvailable: true }, (lock) => {
      if (!lock) {
        resolve(false)
        return undefined
      }
      return new Promise<void>((release) => {
        releaseConfirm = () => {
          releaseConfirm = null
          release()
        }
        resolve(true)
      })
    })
  })
}

function letGoOfConfirm() {
  releaseConfirm?.()
}

// Signed out (here, in another tab, or the sign-in ended): nothing of the
// person's stays on this device.
onSignedOut(() => {
  generation++
  session++
  letGoOfConfirm()
  set({ status: 'loading' })
  started = false
  // Under the lock: after a write still under way, which then stays not.
  void withRootLock(() => removeAllRoots()).catch(() => undefined)
})

/**
 * Reads where messages stand: the server's record, and the root this
 * device keeps. A root whose keys aren't the record's is dropped.
 */
export async function loadE2ee(): Promise<void> {
  started = true
  const asked = ++generation
  const current = () => asked === generation
  try {
    const account = await ownAccount()
    if (!current()) return
    await removeOtherRoots(account.actor)
    if (!account.record || !account.recovery) {
      await removeRoot(account.actor)
      if (current()) set({ status: 'off', actor: account.actor })
      return
    }
    const withRecord = account as OwnAccount & { record: NonNullable<OwnAccount['record']> }
    const kept = await readRoot(account.actor)
    if (!current()) return
    if (!kept) {
      set({ status: 'locked', account: withRecord, replaced: false, tookOver: false })
      return
    }
    const record = accountRecordFromJson(account.record)
    const secrets = kept.keyVersion === record.keyVersion ? secretsFor(kept.root, record, account.actor) : null
    if (!secrets) {
      await removeRoot(account.actor)
      if (current()) set({ status: 'locked', account: withRecord, replaced: true, tookOver: false })
      return
    }
    const device = new Device(account.actor, secrets)
    if (kept.recoveryConfirmed) {
      letGoOfConfirm()
      set({ status: 'ready', device })
      return
    }
    // The recovery key was shown but never typed back: it may be lost.
    // A new one is made and shown, unless another tab is showing one.
    if (!(await holdConfirmLock())) {
      if (current()) set({ status: 'confirmElsewhere' })
      return
    }
    if (current()) await newRecoveryKey(device, 'unconfirmed')
  } catch (error) {
    if (current()) set({ status: 'failed', error })
  }
}

async function newRecoveryKey(device: Device, reason: ConfirmReason, asked = session): Promise<void> {
  const { recoveryKeyText } = await withRootLock(async () => {
    stillSignedIn(asked)
    const sealed = await sealUnderNewRecoveryKey(device.root, device.actor, device.keyVersion)
    // Not confirmed until typed back: a reload before that makes another.
    await confirmRecovery(device.actor, device.keyVersion, false)
    await putRecovery({ keyVersion: device.keyVersion, ...sealed.recovery })
    return sealed
  })
  stillSignedIn(asked)
  set({ status: 'confirm', device, recoveryKey: recoveryKeyText, reason })
}

/** The server took another device's keys first (`PUT /e2ee/account`, `PUT /e2ee/account/recovery`). */
const changedElsewhere = (error: unknown) => error instanceof ApiError && error.code === 'E2EE_KEY_VERSION_CONFLICT'

/** Turns messages on: new keys, and a recovery key to show once. */
export async function setUpMessages(): Promise<void> {
  const state = e2eeNow()
  if (state.status !== 'off') return
  const { actor } = state
  const asked = session
  if (!(await holdConfirmLock())) {
    await loadE2ee()
    return
  }
  /** Another device was first: its recovery key opens the keys here. */
  const tookOver = async () => {
    await loadE2ee()
    const after = e2eeNow()
    if (after.status === 'locked') set({ ...after, replaced: false, tookOver: true })
  }
  try {
    const made = await withRootLock(async () => {
      stillSignedIn(asked)
      const account = await ownAccount()
      if (account.record) return null
      const { secrets, recoveryKeyText, body } = await newAccount(actor, 1, null)
      stillSignedIn(asked)
      // Kept first: if the server takes the record, the root is already
      // here. It stays when the answer fails, which may have been lost
      // after the server took it: loading again keeps it or drops it.
      await writeRoot({ actor, keyVersion: 1, root: secrets.root, recoveryConfirmed: false })
      await putAccount(body)
      return { device: new Device(actor, secrets), recoveryKeyText }
    })
    stillSignedIn(asked)
    if (!made) {
      letGoOfConfirm()
      await tookOver()
      return
    }
    tell()
    set({ status: 'confirm', device: made.device, recoveryKey: made.recoveryKeyText, reason: 'setup' })
  } catch (error) {
    letGoOfConfirm()
    if (error instanceof SignedOutMeanwhile) return
    if (changedElsewhere(error)) {
      await tookOver()
      return
    }
    throw error
  }
}

/** The person typed part of the recovery key back: messages can be used. */
export async function recoveryKeySaved(): Promise<void> {
  const state = e2eeNow()
  if (state.status !== 'confirm') return
  const { device } = state
  const asked = session
  await confirmRecovery(device.actor, device.keyVersion, true)
  if (asked !== session) return
  letGoOfConfirm()
  tell()
  set({ status: 'ready', device })
}

/**
 * A new device: the recovery key opens the root the server keeps sealed.
 * Throws `E2eeError` `recovery_key_invalid` (a typo, or no recovery key)
 * or `recovery_key_wrong` (one, but not this account's).
 */
export async function recoverWith(text: string): Promise<void> {
  const state = e2eeNow()
  if (state.status !== 'locked') return
  const asked = session
  const recoveryKey = parseRecoveryKey(text)
  const { account } = state
  const record = accountRecordFromJson(account.record)
  const root = await openRoot(
    { salt: fromBase64Url(account.recovery!.salt), bundle: fromBase64Url(account.recovery!.bundle) },
    recoveryKey,
    account.actor,
    record.keyVersion,
  )
  // The record the server shows must be of the root that just opened.
  const secrets = secretsFor(root, record, account.actor)
  if (!secrets) throw new Error('The server answered a record of other keys.')
  const wrote = await withRootLock(async () => {
    if (asked !== session) return false
    await writeRoot({ actor: account.actor, keyVersion: record.keyVersion, root, recoveryConfirmed: true })
    return true
  })
  if (!wrote || asked !== session) return
  tell()
  set({ status: 'ready', device: new Device(account.actor, secrets) })
}

/** The same keys under a new recovery key; the old one opens nothing any more. */
export async function changeRecoveryKey(): Promise<void> {
  const state = e2eeNow()
  if (state.status !== 'ready') return
  const { device } = state
  const asked = session
  if (!(await holdConfirmLock())) {
    set({ status: 'confirmElsewhere' })
    return
  }
  try {
    await newRecoveryKey(device, 'change', asked)
    tell()
  } catch (error) {
    letGoOfConfirm()
    if (error instanceof SignedOutMeanwhile) return
    if (changedElsewhere(error)) {
      await loadE2ee()
      return
    }
    throw error
  }
}

/**
 * Starts over: a new root, key version + 1. Messages sent to the person
 * before stay shut to them, and the people they talk to are warned that
 * their keys changed.
 */
export async function startOver(): Promise<void> {
  const state = e2eeNow()
  if (state.status !== 'ready' && state.status !== 'locked') return
  const actor = state.status === 'ready' ? state.device.actor : state.account.actor
  const asked = session
  if (!(await holdConfirmLock())) {
    set({ status: 'confirmElsewhere' })
    return
  }
  try {
    const made = await withRootLock(async () => {
      stillSignedIn(asked)
      const account = await ownAccount()
      const current = account.record ? accountRecordFromJson(account.record).keyVersion : 0
      const { secrets, recoveryKeyText, body } = await newAccount(actor, current + 1, current || null)
      stillSignedIn(asked)
      // The server first: until it takes the new record, the old root stays.
      await putAccount(body)
      await writeRoot({ actor, keyVersion: current + 1, root: secrets.root, recoveryConfirmed: false })
      return { device: new Device(actor, secrets), recoveryKeyText }
    })
    stillSignedIn(asked)
    tell()
    set({ status: 'confirm', device: made.device, recoveryKey: made.recoveryKeyText, reason: 'reset' })
  } catch (error) {
    letGoOfConfirm()
    if (error instanceof SignedOutMeanwhile) return
    if (changedElsewhere(error)) {
      await loadE2ee()
      return
    }
    throw error
  }
}

/** This device's keys turned out replaced (a send said so): read everything again. */
export function ownKeysReplaced(): void {
  void loadE2ee()
}

/** Where messages stand as far as it's known: unlike `useE2ee`, doesn't have it read. */
export const useE2eeNow = (): E2eeState => useStore(store)

/** Where messages stand on this device; read once, the first time it's asked. */
export function useE2ee(): E2eeState {
  const current = useE2eeNow()
  useEffect(() => {
    if (!started) void loadE2ee()
  }, [])
  return current
}

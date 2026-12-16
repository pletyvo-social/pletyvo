import { accountRecordFromJson, fromBase64Url, openRoot, parseRecoveryKey } from '@pletyvo/e2ee'
import { useEffect, useSyncExternalStore } from 'react'
import { ApiError } from '../api'
import { type OwnAccount, ownAccount, putAccount, putRecovery } from '../messages/api'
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

let state: E2eeState = { status: 'loading' }
/** Which load this is: an answer to an older one, or from before a sign-out, is dropped. */
let generation = 0
let started = false
const listeners = new Set<() => void>()
/** Lets go of the confirm lock this tab holds, if it holds it. */
let releaseConfirm: (() => void) | null = null

const ROOT_LOCK = 'pletyvo:e2ee-root'
const CONFIRM_LOCK = 'pletyvo:e2ee-confirm'
const tabs = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('pletyvo:e2ee')

function set(next: E2eeState) {
  state = next
  for (const listener of listeners) listener()
}

/** The other tabs read the state again: the root, or the record, changed. */
function tell() {
  tabs?.postMessage('changed')
}

tabs?.addEventListener('message', () => {
  if (started && state.status !== 'confirm') void loadE2ee()
})

function withRootLock<T>(work: () => Promise<T>): Promise<T> {
  return navigator.locks ? navigator.locks.request(ROOT_LOCK, work) : work()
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
  letGoOfConfirm()
  set({ status: 'loading' })
  started = false
  void removeAllRoots().catch(() => undefined)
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

async function newRecoveryKey(device: Device, reason: ConfirmReason): Promise<void> {
  const { recoveryKeyText } = await withRootLock(async () => {
    const sealed = await sealUnderNewRecoveryKey(device.root, device.actor, device.keyVersion)
    // Not confirmed until typed back: a reload before that makes another.
    await confirmRecovery(device.actor, device.keyVersion, false)
    await putRecovery({ keyVersion: device.keyVersion, ...sealed.recovery })
    return sealed
  })
  set({ status: 'confirm', device, recoveryKey: recoveryKeyText, reason })
}

/** The server took another device's keys first (`PUT /e2ee/account`, `PUT /e2ee/account/recovery`). */
const changedElsewhere = (error: unknown) => error instanceof ApiError && error.code === 'E2EE_KEY_VERSION_CONFLICT'

/** Turns messages on: new keys, and a recovery key to show once. */
export async function setUpMessages(): Promise<void> {
  if (state.status !== 'off') return
  const { actor } = state
  if (!(await holdConfirmLock())) {
    await loadE2ee()
    return
  }
  try {
    const made = await withRootLock(async () => {
      const account = await ownAccount()
      if (account.record) return null
      const { secrets, recoveryKeyText, body } = await newAccount(actor, 1, null)
      // Kept first: if the server takes the record, the root is already here.
      await writeRoot({ actor, keyVersion: 1, root: secrets.root, recoveryConfirmed: false })
      try {
        await putAccount(body)
      } catch (error) {
        await removeRoot(actor)
        throw error
      }
      return { device: new Device(actor, secrets), recoveryKeyText }
    })
    if (!made) {
      // Another device was first: its recovery key opens the keys here.
      letGoOfConfirm()
      await loadE2ee()
      const after = e2eeNow()
      if (after.status === 'locked') set({ ...after, tookOver: true })
      return
    }
    tell()
    set({ status: 'confirm', device: made.device, recoveryKey: made.recoveryKeyText, reason: 'setup' })
  } catch (error) {
    letGoOfConfirm()
    if (changedElsewhere(error)) {
      await loadE2ee()
      const after = e2eeNow()
      if (after.status === 'locked') set({ ...after, tookOver: true })
      return
    }
    throw error
  }
}

/** The person typed part of the recovery key back: messages can be used. */
export async function recoveryKeySaved(): Promise<void> {
  if (state.status !== 'confirm') return
  const { device } = state
  await confirmRecovery(device.actor, device.keyVersion, true)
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
  if (state.status !== 'locked') return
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
  await withRootLock(() => writeRoot({ actor: account.actor, keyVersion: record.keyVersion, root, recoveryConfirmed: true }))
  tell()
  set({ status: 'ready', device: new Device(account.actor, secrets) })
}

/** The same keys under a new recovery key; the old one opens nothing any more. */
export async function changeRecoveryKey(): Promise<void> {
  if (state.status !== 'ready') return
  const { device } = state
  if (!(await holdConfirmLock())) {
    set({ status: 'confirmElsewhere' })
    return
  }
  try {
    await newRecoveryKey(device, 'change')
    tell()
  } catch (error) {
    letGoOfConfirm()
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
  if (state.status !== 'ready' && state.status !== 'locked') return
  const actor = state.status === 'ready' ? state.device.actor : state.account.actor
  if (!(await holdConfirmLock())) {
    set({ status: 'confirmElsewhere' })
    return
  }
  try {
    const made = await withRootLock(async () => {
      const account = await ownAccount()
      const current = account.record ? accountRecordFromJson(account.record).keyVersion : 0
      const { secrets, recoveryKeyText, body } = await newAccount(actor, current + 1, current || null)
      // The server first: until it takes the new record, the old root stays.
      await putAccount(body)
      await writeRoot({ actor, keyVersion: current + 1, root: secrets.root, recoveryConfirmed: false })
      return { device: new Device(actor, secrets), recoveryKeyText }
    })
    tell()
    set({ status: 'confirm', device: made.device, recoveryKey: made.recoveryKeyText, reason: 'reset' })
  } catch (error) {
    letGoOfConfirm()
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

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function e2eeNow(): E2eeState {
  return state
}

/** Where messages stand on this device; read once, the first time it's asked. */
export function useE2ee(): E2eeState {
  const current = useSyncExternalStore(subscribe, e2eeNow, e2eeNow)
  useEffect(() => {
    if (!started) void loadE2ee()
  }, [])
  return current
}

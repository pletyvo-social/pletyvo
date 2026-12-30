import { api, ApiError } from '@pletyvo/api-client/api'
import i18n from '../i18n'
import { isAppleMobile, isStandalone } from './installPrompt'

/*
 * Web Push: notifications in a closed browser, through its push service
 * (Google's, Mozilla's, Apple's), encrypted. One subscription per sign-in:
 * `/api/v1/auth/push-subscription` (apps/backend/src/notifications).
 */

/** The localStorage key that keeps the answer to "Turn on notifications?". */
export const PROMPT_KEY = 'pletyvo.notificationPrompt'

export type PromptAnswer = {
  answer: 'enabled' | 'denied' | 'later'
  /** When it was given (ms). */
  at: number
  /** How many times the person said "Not now". */
  laters: number
}

const LATER_MS = 30 * 24 * 60 * 60 * 1000

export type PromptCheck = {
  /** The server's VAPID key; null with push off. */
  publicKey: string | null
  /** The browser has a service worker, PushManager and Notification. */
  supported: boolean
  permission: NotificationPermission
  /** A Safari tab on iPhone or iPad: push only works in the app added to the Home Screen. */
  iosTab: boolean
  installOfferOpen: boolean
  saved: PromptAnswer | null
  now: number
}

/**
 * Whether to offer notifications now: push on the server and in the
 * browser, nothing decided yet (permission "default"), not a Safari tab on
 * iOS, after the install offer, and not answered, or "Not now" once more
 * than 30 days ago.
 */
export function shouldPrompt({ publicKey, supported, permission, iosTab, installOfferOpen, saved, now }: PromptCheck): boolean {
  if (!publicKey || !supported || permission !== 'default' || iosTab || installOfferOpen) return false
  if (!saved) return true
  return saved.answer === 'later' && saved.laters < 2 && now - saved.at > LATER_MS
}

/** The answer after one more "Not now". */
export function laterAnswer(saved: PromptAnswer | null, now: number): PromptAnswer {
  return { answer: 'later', at: now, laters: (saved?.answer === 'later' ? saved.laters : 0) + 1 }
}

export function savedAnswer(): PromptAnswer | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(PROMPT_KEY) ?? 'null')
    const answer = value as PromptAnswer | null
    return answer && ['enabled', 'denied', 'later'].includes(answer.answer) && typeof answer.at === 'number' ? answer : null
  } catch {
    return null
  }
}

export function saveAnswer(answer: PromptAnswer): void {
  try {
    localStorage.setItem(PROMPT_KEY, JSON.stringify(answer))
  } catch {
    // Storage is off (a private window): the offer may come back.
  }
}

/** `pushManager.subscribe()`'s key: the base64url public key as bytes. */
export function applicationServerKey(publicKey: string): Uint8Array<ArrayBuffer> {
  const base64 = publicKey.replace(/-/g, '+').replace(/_/g, '/')
  const binary = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4))
  const bytes = new Uint8Array(new ArrayBuffer(binary.length))
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

export function pushSupported(): boolean {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
}

/** A Safari tab on iPhone or iPad, where push needs the app added to the Home Screen. */
export function isIosTab(): boolean {
  return isAppleMobile(navigator.userAgent, navigator.maxTouchPoints ?? 0) && !isStandalone()
}

/** How long subscribing waits for a service worker that is still installing. */
export const READY_MS = 30_000

/** No service worker to subscribe with: reloading the page registers it again. */
function noWorker(): ApiError {
  return new ApiError(0, 'NO_SERVICE_WORKER', i18n.t('notifications.noWorker'))
}

/**
 * `pushManager.subscribe()` with the failure people can act on: an
 * AbortError is the browser not reaching its push service, as in Brave
 * with "Use Google services for push messaging" off (its default).
 */
async function subscribe(reg: ServiceWorkerRegistration, publicKey: string): Promise<PushSubscription> {
  try {
    return await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: applicationServerKey(publicKey) })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new ApiError(0, 'PUSH_SERVICE_ERROR', i18n.t('notifications.pushService'))
    }
    throw error
  }
}

/**
 * The service worker's registration once it's active, for subscribing.
 * `ready` never settles where no worker is registered (development, a first
 * install that failed), so that fails at once; one still installing gets
 * READY_MS, in case its install fails on the way.
 */
async function readyRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (!pushSupported()) return null
  if (!(await navigator.serviceWorker.getRegistration())) throw noWorker()
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(noWorker()), READY_MS)
  })
  try {
    return await Promise.race([navigator.serviceWorker.ready, late])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * The registration there is now, without waiting: `ready` never settles
 * where no worker is registered (development, a first install that failed).
 */
async function registrationNow(): Promise<ServiceWorkerRegistration | null> {
  if (!pushSupported()) return null
  return (await navigator.serviceWorker.getRegistration()) ?? null
}

/** The browser's subscription, if it has one. */
export async function currentSubscription(): Promise<PushSubscription | null> {
  return (await (await registrationNow())?.pushManager.getSubscription()) ?? null
}

/**
 * Whether `subscription` was made with the server's `publicKey`: one from
 * before the server changed its keys gets no pushes anymore. A browser that
 * doesn't tell its key counts as a match.
 */
export function madeWith(subscription: Pick<PushSubscription, 'options'>, publicKey: string): boolean {
  const key = subscription.options.applicationServerKey
  if (!key) return true
  const have = new Uint8Array(key)
  const want = applicationServerKey(publicKey)
  return have.length === want.length && have.every((byte, i) => byte === want[i])
}

/** Tells the server about this browser's subscription (again: a new sign-in, or the browser renewed it). */
async function send(subscription: PushSubscription): Promise<void> {
  await api<void>('/auth/push-subscription', { method: 'POST', body: subscription.toJSON() })
}

/** The server forgets the subscription, and the browser drops it. */
async function drop(subscription: PushSubscription): Promise<void> {
  await api<void>('/auth/push-subscription', { method: 'DELETE', body: { endpoint: subscription.endpoint } }).catch(() => undefined)
  await subscription.unsubscribe()
}

/**
 * Asks the browser's permission and subscribes. Call it straight from a
 * click: Safari and Firefox show the question only then. Resolves with the
 * permission the person gave.
 */
export async function enablePush(publicKey: string): Promise<NotificationPermission> {
  const permission = await Notification.requestPermission()
  if (permission !== 'granted') return permission
  const reg = await readyRegistration()
  if (!reg) return 'default'
  let subscription = await reg.pushManager.getSubscription()
  if (subscription && !madeWith(subscription, publicKey)) {
    await drop(subscription)
    subscription = null
  }
  const created = subscription === null
  subscription ??= await subscribe(reg, publicKey)
  try {
    await send(subscription)
  } catch (error) {
    // The server didn't take it: a subscription made just now would make
    // this device look on in settings while nothing comes.
    if (created) await subscription.unsubscribe().catch(() => undefined)
    throw error
  }
  return permission
}

/** Stops push on this device: the server forgets it, and the browser unsubscribes. */
export async function disablePush(): Promise<void> {
  const subscription = await currentSubscription()
  if (subscription) await drop(subscription)
}

/**
 * At start: a subscription the browser holds (renewed by the service
 * worker, or from before signing in again) is given to this sign-in, if it
 * was made with the server's key.
 */
export async function syncPush(publicKey: string | null): Promise<void> {
  if (!publicKey || !pushSupported() || Notification.permission !== 'granted') return
  const subscription = await currentSubscription()
  if (subscription && madeWith(subscription, publicKey)) await send(subscription)
}

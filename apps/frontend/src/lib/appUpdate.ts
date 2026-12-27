import { useSyncExternalStore } from 'react'

/*
 * A new version of the web app, once deployed, reaches the tabs and
 * installed apps that are already open.
 *
 * The service worker (src/sw.ts) takes over as soon as it's installed, but
 * a page keeps running the JavaScript it loaded with. So the app asks for a
 * new sw.js every hour and when it comes back to the front, and once a new
 * worker takes control of this page, the page is on the old version: it
 * loads again at a moment that loses nothing. That is when it's hidden (with
 * nothing unsent in it), or on the next move to another page. Meanwhile a
 * notice offers to reload at once (UpdateNotice).
 *
 * We register the worker ourselves rather than with vite-plugin-pwa's
 * register module (`virtual:pwa-register`): in `autoUpdate` mode it reloads
 * the page the moment the new worker takes over, typing or not.
 */

/** How often an open app asks for a new version. */
export const CHECK_EVERY_MS = 60 * 60 * 1000

/** Coming back to the tab asks too, but no more often than this. */
export const VISIBLE_CHECK_MS = 5 * 60 * 1000

/**
 * The app doesn't reload by itself again this soon after the last time: a
 * file that is still missing, or two versions taking turns, would reload it
 * forever.
 */
export const RELOAD_GUARD_MS = 60 * 1000

/**
 * Still here this long after a reload started, the page stays: the browser
 * asked first, for something unsent (lib/messages/thread.ts), and the person
 * said no. Another reload may start then.
 */
export const STAYED_MS = 10 * 1000

/** The sessionStorage key that keeps when this tab last reloaded by itself. */
export const RELOADED_AT_KEY = 'pletyvo.reloadedAt'

/** Fields whose text a reload would lose. */
const TEXT_INPUTS = new Set(['text', 'search', 'email', 'url', 'tel', 'password', 'number'])

/** Whether it's time to ask for a new version again, the last check being at `lastCheck`. */
export function checkDue(now: number, lastCheck: number): boolean {
  return now - lastCheck >= VISIBLE_CHECK_MS
}

/** Whether the app may reload by itself, having last done so at `lastReload` (null: not in this tab). */
export function mayReloadAgain(now: number, lastReload: number | null): boolean {
  return lastReload === null || now - lastReload >= RELOAD_GUARD_MS
}

/**
 * Whether `root` holds something someone may still be writing: a hidden tab
 * like that stays as it is. That is text in a field, or a form marked with
 * `data-unsent`. A form whose draft lives outside text fields (pictures
 * picked, an audience chosen) marks itself so while it has one.
 */
export function hasUnsentText(root: ParentNode): boolean {
  if (root.querySelector('[data-unsent]')) return true
  for (const field of root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')) {
    if (field.disabled || field.readOnly) continue
    if (field instanceof HTMLInputElement && !TEXT_INPUTS.has(field.type)) continue
    if (field.value.trim() !== '') return true
  }
  for (const element of root.querySelectorAll<HTMLElement>('[contenteditable]:not([contenteditable="false"])')) {
    if (element.textContent?.trim()) return true
  }
  return false
}

const holds = new Set<() => boolean>()

/**
 * `hold` says whether something unsent is kept that the page doesn't show
 * (`hasUnsentText` sees only what it does). While it is, the app doesn't
 * reload by itself for a new version; the notice's button still does.
 */
export function holdUpdates(hold: () => boolean): void {
  holds.add(hold)
}

const held = () => [...holds].some((hold) => hold())

export type UpdateOptions = {
  /** Register the service worker: only built apps have one (the dev server has no sw.js). */
  register?: boolean
  /** Loads the page again; tests pass their own. */
  reload?: () => void
}

/** A new worker took over a page that was on the previous one. */
let ready = false
/** A reload has started: nothing else asks for one. */
let reloading = false
let reloadPage: () => void = () => location.reload()
const listeners = new Set<() => void>()

function changed() {
  for (const listener of listeners) listener()
}

function lastReload(): number | null {
  try {
    const value = Number(sessionStorage.getItem(RELOADED_AT_KEY))
    return value > 0 ? value : null
  } catch {
    return null
  }
}

/**
 * Loads the page again, once. One the app decides on by itself (`asked`
 * false) is skipped within RELOAD_GUARD_MS of the last; one the person asked
 * for always goes. Returns whether the page is reloading.
 */
function reloadOnce(asked: boolean): boolean {
  if (reloading) return true
  const now = Date.now()
  if (!asked && !mayReloadAgain(now, lastReload())) return false
  reloading = true
  try {
    sessionStorage.setItem(RELOADED_AT_KEY, String(now))
  } catch {
    // Storage is off (a private window): only the in-page guard holds.
  }
  setTimeout(() => {
    reloading = false
  }, STAYED_MS)
  reloadPage()
  return true
}

/** A hidden page on the old version reloads, unless it holds something not yet sent. */
function reloadIfHidden() {
  if (ready && document.visibilityState === 'hidden' && !hasUnsentText(document) && !held()) reloadOnce(false)
}

/**
 * Starts watching for new versions: registers the service worker, checks for
 * a new one now and then, and reloads for a missing file of an old build.
 * Called once, from main.tsx. Returns a function that stops it all (tests).
 */
export function startAppUpdates({ register = import.meta.env.PROD, reload }: UpdateOptions = {}): () => void {
  if (reload) reloadPage = reload
  const stops: (() => void)[] = []

  // A route's file from the build before a deploy is gone: loading the page
  // again gets the new one. Happens on the way to another page, so nothing
  // is lost. If the file is still missing, the error stays.
  const preloadFailed = (event: Event) => {
    if (reloadOnce(false)) event.preventDefault()
  }
  window.addEventListener('vite:preloadError', preloadFailed)
  stops.push(() => window.removeEventListener('vite:preloadError', preloadFailed))

  if (register && 'serviceWorker' in navigator) watchWorker(navigator.serviceWorker, stops)

  return () => {
    for (const stop of stops) stop()
    ready = false
    reloading = false
    reloadPage = () => location.reload()
    changed()
  }
}

function watchWorker(worker: ServiceWorkerContainer, stops: (() => void)[]) {
  let registration: ServiceWorkerRegistration | null = null
  let lastCheck = 0
  let stopped = false
  stops.push(() => {
    stopped = true
  })

  function check() {
    lastCheck = Date.now()
    registration?.update().catch(() => undefined)
  }

  // A page loaded without a worker gets its first one from this very load:
  // that one's version is the page's own, so it changes nothing.
  let controlled = worker.controller !== null
  const controllerChanged = () => {
    if (!controlled) {
      controlled = true
      return
    }
    if (ready) return
    ready = true
    changed()
    reloadIfHidden()
  }
  worker.addEventListener('controllerchange', controllerChanged)
  stops.push(() => worker.removeEventListener('controllerchange', controllerChanged))

  // Hidden, now or later, a page on the old version loads the new one.
  // Back in front, it asks for a new version, if it hasn't lately.
  const visibilityChanged = () => {
    reloadIfHidden()
    if (document.visibilityState === 'visible' && registration && checkDue(Date.now(), lastCheck)) check()
  }
  document.addEventListener('visibilitychange', visibilityChanged)
  stops.push(() => document.removeEventListener('visibilitychange', visibilityChanged))

  // After the page's own files, as the plugin's script did, so the first
  // visit isn't slowed down by the worker's downloads.
  const registerWorker = () => {
    worker.register('/sw.js', { scope: '/' }).then(
      (value) => {
        if (stopped) return
        registration = value
        // Registering looked for a new version just now.
        lastCheck = Date.now()
        const timer = setInterval(check, CHECK_EVERY_MS)
        stops.push(() => clearInterval(timer))
      },
      // No worker: the app works without one, and turning on push says
      // so (lib/push.ts).
      () => undefined,
    )
  }
  if (document.readyState === 'complete') registerWorker()
  else {
    window.addEventListener('load', registerWorker, { once: true })
    stops.push(() => window.removeEventListener('load', registerWorker))
  }
}

/** Whether this page runs the old version, a new one being ready. */
export function updateReady(): boolean {
  return ready
}

/** The person asked for the new version (the notice's button). */
export function reloadForUpdate(): void {
  reloadOnce(true)
}

/**
 * Called after each move to another page: on the old version, the page
 * loads again at the same address, on the new one. The move itself left the
 * page before, so nothing typed there is lost; what is kept from it
 * (`holdUpdates`) would be, so then it waits.
 */
export function reloadAfterNavigation(): void {
  if (ready && !held()) reloadOnce(false)
}

export function subscribeToUpdate(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useUpdateReady(): boolean {
  return useSyncExternalStore(subscribeToUpdate, updateReady, () => false)
}

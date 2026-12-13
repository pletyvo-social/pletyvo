import { useSyncExternalStore } from 'react'

/**
 * The offer to install Pletyvo, shown once after signing in or signing up.
 *
 * Chromium browsers (Chrome, Edge, Samsung Internet; Android and desktop)
 * fire `beforeinstallprompt` when the app can be installed, and its
 * `prompt()` opens the browser's own install dialog. Safari has no such
 * API: on iPhone and iPad the person adds the app through Share → Add to
 * Home Screen, and on a Mac through File → Add to Dock, so for those we show
 * the steps. Other browsers (Firefox on desktop, for one) and in-app web views
 * (Facebook, Instagram…), which have no Add to Home Screen, get no offer.
 *
 * Once the person installs or says no, the answer is kept in localStorage
 * and the offer never comes back in this browser.
 *
 * Settings can still open the same offer on request, after a no too
 * (`requestInstall`). Closing it keeps an answer again, so the offer after
 * sign-in stays away.
 */

/** The localStorage key that keeps the person's answer. */
export const INSTALL_CHOICE_KEY = 'pletyvo.installPrompt'

export type InstallChoice = 'installed' | 'dismissed'

/**
 * Which offer fits this browser. `android` and `desktop` open the browser's
 * install dialog; `ios` and `macSafari` show how to add the app by hand.
 */
export type InstallKind = 'android' | 'desktop' | 'ios' | 'macSafari'

/** Chromium's install event; not in TypeScript's DOM types. */
export interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>
}

export type Environment = {
  userAgent: string
  maxTouchPoints: number
  /** Running as the installed app, not in a browser tab. */
  standalone: boolean
  /** Chromium said the app can be installed (`beforeinstallprompt`). */
  canPrompt: boolean
}

/**
 * In-app browsers on iOS: their share menu has no Add to Home Screen. A plain
 * web view says no "Safari/" at all; these apps add their own marker.
 */
const IOS_IN_APP = /FBAN|FBAV|Instagram|LinkedInApp|Line\/|MicroMessenger|Snapchat|TikTok|musical_ly|BytedanceWebview|GSA\//

/** An iPhone, iPad or iPod. iPadOS asks for desktop sites, so an iPad says it's a Mac: a Mac has no touch screen. */
export function isAppleMobile(userAgent: string, maxTouchPoints: number): boolean {
  return /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1)
}

/** The offer for this browser, or null when there's nothing to offer. */
export function installKind({ userAgent, maxTouchPoints, standalone, canPrompt }: Environment): InstallKind | null {
  if (standalone) return null
  const ios = isAppleMobile(userAgent, maxTouchPoints)
  if (ios) return /Safari\//.test(userAgent) && !IOS_IN_APP.test(userAgent) ? 'ios' : null
  if (canPrompt) return /Android/.test(userAgent) ? 'android' : 'desktop'
  // Add to Dock needs macOS 14 Sonoma, and the user agent never says which
  // macOS it is (always 10_15_7). Safari 17 and 18 also run on older macOS,
  // without the menu item; Safari 26 needs Sonoma or later.
  const otherEngine = /Chrome|Chromium|CriOS|Edg|OPR|Firefox|FxiOS/.test(userAgent)
  const safari = userAgent.match(/Version\/(\d+)[\d.]* Safari/)
  if (/Macintosh/.test(userAgent) && !otherEngine && safari && Number(safari[1]) >= 26) return 'macSafari'
  return null
}

let deferred: BeforeInstallPromptEvent | null = null
/** Set at sign-in or sign-up; the app shows the offer once it can. */
let pending = false
/** Asked for in Settings: shown even after an answer, until closed. */
let requested = false
const listeners = new Set<() => void>()

function changed() {
  for (const listener of listeners) listener()
}

export function savedChoice(): InstallChoice | null {
  try {
    const value = localStorage.getItem(INSTALL_CHOICE_KEY)
    return value === 'installed' || value === 'dismissed' ? value : null
  } catch {
    return null
  }
}

/** Keeps the answer, so the offer doesn't come back, and closes the offer. */
export function rememberChoice(choice: InstallChoice): void {
  try {
    localStorage.setItem(INSTALL_CHOICE_KEY, choice)
  } catch {
    // Storage is off (a private window): the offer may come back next sign-in.
  }
  pending = false
  requested = false
  changed()
}

/** Running as the installed app, not in a browser tab. */
export function isStandalone(): boolean {
  const nav = navigator as Navigator & { standalone?: boolean }
  return (
    nav.standalone === true ||
    window.matchMedia?.('(display-mode: standalone)').matches === true ||
    window.matchMedia?.('(display-mode: window-controls-overlay)').matches === true
  )
}

/**
 * Listens for Chromium's install events from the first moment: the event
 * often fires on the sign-in page, before there's anything to show.
 * Called once, from main.tsx.
 */
export function listenForInstall(): void {
  window.addEventListener('beforeinstallprompt', (event) => {
    // Our offer replaces Chrome's own banner on Android; the browser menu
    // still has its Install item.
    event.preventDefault()
    deferred = event as BeforeInstallPromptEvent
    changed()
  })
  // An answer given in another tab closes the offer here too.
  window.addEventListener('storage', (event) => {
    if (event.key === INSTALL_CHOICE_KEY || event.key === null) changed()
  })
  window.addEventListener('appinstalled', () => {
    // Installed from our offer or the browser's own menu: nothing left to offer.
    deferred = null
    rememberChoice('installed')
  })
}

/** Called right after signing in or signing up. */
export function offerInstall(): void {
  if (savedChoice()) return
  pending = true
  changed()
}

/**
 * Opens the browser's install dialog and keeps its answer. A no there counts
 * as a no to our offer too. The event can be used only once.
 */
export async function installApp(): Promise<void> {
  const event = deferred
  if (!event) return
  deferred = null
  try {
    await event.prompt()
    const { outcome } = await event.userChoice
    rememberChoice(outcome === 'accepted' ? 'installed' : 'dismissed')
  } catch {
    // The browser refused to show its dialog: don't ask again this time.
    pending = false
    requested = false
    changed()
  }
}

/**
 * Opens the offer now, from the entry in Settings, even if the person said no
 * to it before. Does nothing where there's nothing to offer.
 */
export function requestInstall(): void {
  if (!availableInstall()) return
  requested = true
  changed()
}

/** Calls `listener` whenever the offer may have changed. */
export function subscribeToOffer(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * What this browser can install now, whatever the person answered before:
 * null inside the installed app, once Chromium no longer offers it (it's
 * installed, or its dialog was just used), or where it can't be installed.
 */
export function availableInstall(): InstallKind | null {
  return installKind({
    userAgent: navigator.userAgent,
    maxTouchPoints: navigator.maxTouchPoints ?? 0,
    standalone: isStandalone(),
    canPrompt: deferred !== null,
  })
}

/** The offer to show now, or null. */
export function currentOffer(): InstallKind | null {
  if (!requested && (!pending || savedChoice())) return null
  return availableInstall()
}

export function useInstallOffer(): InstallKind | null {
  return useSyncExternalStore(subscribeToOffer, currentOffer, () => null)
}

/** For the entry in Settings: shown while there's something to install. */
export function useAvailableInstall(): InstallKind | null {
  return useSyncExternalStore(subscribeToOffer, availableInstall, () => null)
}

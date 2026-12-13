import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { INSTALL_CHOICE_KEY, installKind } from './installPrompt'

const UA = {
  iphone:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
  iphoneChrome:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/138.0.0.0 Mobile/15E148 Safari/604.1',
  // iPadOS asks for the desktop site and says it's a Mac.
  ipad: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15',
  macSafari:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15',
  // Also runs on macOS Ventura, which has no Add to Dock.
  macSafari18:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15',
  iphoneInstagram:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22F76 Instagram 385.0.0.25.83 (iPhone15,2; iOS 18_5; en_US; en; scale=3.00; 1179x2556; 748207467)',
  iphoneWebView:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
  macChrome:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36',
  android:
    'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Mobile Safari/537.36',
  androidFirefox: 'Mozilla/5.0 (Android 15; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0',
  windowsChrome:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36',
  windowsFirefox: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0',
}

const env = (userAgent: string, over: { maxTouchPoints?: number; standalone?: boolean; canPrompt?: boolean } = {}) => ({
  userAgent,
  maxTouchPoints: over.maxTouchPoints ?? 0,
  standalone: over.standalone ?? false,
  canPrompt: over.canPrompt ?? false,
})

describe('installKind', () => {
  it('opens the browser dialog where Chromium offers it', () => {
    expect(installKind(env(UA.android, { canPrompt: true, maxTouchPoints: 5 }))).toBe('android')
    expect(installKind(env(UA.windowsChrome, { canPrompt: true }))).toBe('desktop')
    expect(installKind(env(UA.macChrome, { canPrompt: true }))).toBe('desktop')
  })

  it('shows the Share steps on iPhone and iPad, in any browser', () => {
    expect(installKind(env(UA.iphone, { maxTouchPoints: 5 }))).toBe('ios')
    expect(installKind(env(UA.iphoneChrome, { maxTouchPoints: 5 }))).toBe('ios')
    expect(installKind(env(UA.ipad, { maxTouchPoints: 5 }))).toBe('ios')
  })

  it('shows the Dock steps in Safari 26+ on a Mac, which needs macOS Sonoma', () => {
    expect(installKind(env(UA.macSafari))).toBe('macSafari')
    expect(installKind(env(UA.macSafari18))).toBeNull()
  })

  it('offers nothing in iOS in-app web views, which have no Add to Home Screen', () => {
    expect(installKind(env(UA.iphoneInstagram, { maxTouchPoints: 5 }))).toBeNull()
    expect(installKind(env(UA.iphoneWebView, { maxTouchPoints: 5 }))).toBeNull()
  })

  it("offers nothing where the browser can't install it", () => {
    expect(installKind(env(UA.windowsFirefox))).toBeNull()
    expect(installKind(env(UA.androidFirefox, { maxTouchPoints: 5 }))).toBeNull()
    // Chromium already installed it, or can't: no event, no offer.
    expect(installKind(env(UA.windowsChrome))).toBeNull()
    expect(installKind(env(UA.macChrome))).toBeNull()
  })

  it('offers nothing inside the installed app', () => {
    expect(installKind(env(UA.android, { canPrompt: true, standalone: true }))).toBeNull()
    expect(installKind(env(UA.iphone, { maxTouchPoints: 5, standalone: true }))).toBeNull()
  })
})

/** A fresh page: the module starts over, listening for the browser's events. */
async function load() {
  vi.resetModules()
  const lib = await import('./installPrompt')
  lib.listenForInstall()
  return lib
}

function fireBeforeInstallPrompt(outcome: 'accepted' | 'dismissed') {
  const prompt = vi.fn(() => Promise.resolve())
  const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
    prompt,
    userChoice: Promise.resolve({ outcome, platform: 'web' }),
  })
  window.dispatchEvent(event)
  return { event, prompt }
}

describe('the offer after sign-in', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(UA.windowsChrome)
    window.matchMedia = vi.fn(() => ({ matches: false }) as MediaQueryList)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('comes after sign-in, once the browser says it can install', async () => {
    const lib = await load()
    lib.offerInstall()
    expect(lib.currentOffer()).toBeNull()

    const { event } = fireBeforeInstallPrompt('accepted')
    // Chrome's own banner gives way to our offer.
    expect(event.defaultPrevented).toBe(true)
    expect(lib.currentOffer()).toBe('desktop')
  })

  it('waits for a sign-in, even when the browser can install', async () => {
    const lib = await load()
    fireBeforeInstallPrompt('accepted')
    expect(lib.currentOffer()).toBeNull()
  })

  it('keeps an install for good', async () => {
    const lib = await load()
    const { prompt } = fireBeforeInstallPrompt('accepted')
    lib.offerInstall()
    await lib.installApp()
    expect(prompt).toHaveBeenCalledOnce()
    expect(localStorage.getItem(INSTALL_CHOICE_KEY)).toBe('installed')
    expect(lib.currentOffer()).toBeNull()

    // The next sign-in, on a new page: no offer.
    const next = await load()
    fireBeforeInstallPrompt('accepted')
    next.offerInstall()
    expect(next.currentOffer()).toBeNull()
  })

  it("keeps a no in the browser's dialog for good", async () => {
    const lib = await load()
    fireBeforeInstallPrompt('dismissed')
    lib.offerInstall()
    await lib.installApp()
    expect(localStorage.getItem(INSTALL_CHOICE_KEY)).toBe('dismissed')
    expect(lib.currentOffer()).toBeNull()
  })

  it('keeps a no to our offer for good', async () => {
    const lib = await load()
    fireBeforeInstallPrompt('accepted')
    lib.offerInstall()
    lib.rememberChoice('dismissed')
    expect(lib.currentOffer()).toBeNull()

    const next = await load()
    fireBeforeInstallPrompt('accepted')
    next.offerInstall()
    expect(next.currentOffer()).toBeNull()
  })

  it('closes when the app is installed from the browser menu', async () => {
    const lib = await load()
    fireBeforeInstallPrompt('accepted')
    lib.offerInstall()
    window.dispatchEvent(new Event('appinstalled'))
    expect(localStorage.getItem(INSTALL_CHOICE_KEY)).toBe('installed')
    expect(lib.currentOffer()).toBeNull()
  })

  it('closes when another tab keeps an answer', async () => {
    const lib = await load()
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(UA.iphone)
    lib.offerInstall()
    expect(lib.currentOffer()).toBe('ios')
    const listener = vi.fn()
    const unsubscribe = lib.subscribeToOffer(listener)
    localStorage.setItem(INSTALL_CHOICE_KEY, 'dismissed')
    window.dispatchEvent(new StorageEvent('storage', { key: INSTALL_CHOICE_KEY, newValue: 'dismissed' }))
    expect(listener).toHaveBeenCalled()
    expect(lib.currentOffer()).toBeNull()
    unsubscribe()
  })

  it('shows nothing inside the installed app', async () => {
    window.matchMedia = vi.fn((query: string) => ({ matches: query === '(display-mode: standalone)' }) as MediaQueryList)
    const lib = await load()
    fireBeforeInstallPrompt('accepted')
    lib.offerInstall()
    expect(lib.currentOffer()).toBeNull()
  })

  it('shows the Share steps on an iPhone, where there is no install event', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(UA.iphone)
    const lib = await load()
    lib.offerInstall()
    expect(lib.currentOffer()).toBe('ios')
  })
})

describe('the offer from Settings', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(UA.windowsChrome)
    window.matchMedia = vi.fn(() => ({ matches: false }) as MediaQueryList)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('opens after a no, and the offer after sign-in stays away', async () => {
    const lib = await load()
    fireBeforeInstallPrompt('accepted')
    lib.offerInstall()
    lib.rememberChoice('dismissed')
    expect(lib.currentOffer()).toBeNull()
    expect(lib.availableInstall()).toBe('desktop')

    lib.requestInstall()
    expect(lib.currentOffer()).toBe('desktop')
    lib.rememberChoice('dismissed')
    expect(lib.currentOffer()).toBeNull()
    expect(localStorage.getItem(INSTALL_CHOICE_KEY)).toBe('dismissed')

    // The next sign-in, on a new page: still no offer on its own.
    const next = await load()
    fireBeforeInstallPrompt('accepted')
    next.offerInstall()
    expect(next.currentOffer()).toBeNull()
  })

  it("opens the browser's dialog from there", async () => {
    const lib = await load()
    const { prompt } = fireBeforeInstallPrompt('accepted')
    lib.requestInstall()
    expect(lib.currentOffer()).toBe('desktop')
    await lib.installApp()
    expect(prompt).toHaveBeenCalledOnce()
    expect(localStorage.getItem(INSTALL_CHOICE_KEY)).toBe('installed')
    expect(lib.currentOffer()).toBeNull()
  })

  it('shows the Share steps on an iPhone, after a no too', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(UA.iphone)
    localStorage.setItem(INSTALL_CHOICE_KEY, 'dismissed')
    const lib = await load()
    expect(lib.availableInstall()).toBe('ios')
    lib.requestInstall()
    expect(lib.currentOffer()).toBe('ios')
  })

  it("doesn't open again on its own once closed", async () => {
    const lib = await load()
    fireBeforeInstallPrompt('accepted')
    lib.requestInstall()
    lib.rememberChoice('dismissed')
    // Chromium offers the app again later on the same page.
    fireBeforeInstallPrompt('accepted')
    expect(lib.currentOffer()).toBeNull()
  })

  it("doesn't open again on its own after the browser refused its dialog", async () => {
    const lib = await load()
    const { event } = fireBeforeInstallPrompt('accepted')
    event.prompt.mockRejectedValueOnce(new Error('NotAllowedError'))
    lib.requestInstall()
    await lib.installApp()
    expect(lib.currentOffer()).toBeNull()
    fireBeforeInstallPrompt('accepted')
    expect(lib.currentOffer()).toBeNull()
  })

  it("offers nothing where the browser can't install it", async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(UA.windowsFirefox)
    const lib = await load()
    expect(lib.availableInstall()).toBeNull()
    lib.requestInstall()
    expect(lib.currentOffer()).toBeNull()
  })

  it('offers nothing inside the installed app', async () => {
    window.matchMedia = vi.fn((query: string) => ({ matches: query === '(display-mode: standalone)' }) as MediaQueryList)
    const lib = await load()
    fireBeforeInstallPrompt('accepted')
    expect(lib.availableInstall()).toBeNull()
    lib.requestInstall()
    expect(lib.currentOffer()).toBeNull()
  })

  it('goes away, and closes, once the app is installed', async () => {
    const lib = await load()
    fireBeforeInstallPrompt('accepted')
    lib.requestInstall()
    const listener = vi.fn()
    const unsubscribe = lib.subscribeToOffer(listener)
    window.dispatchEvent(new Event('appinstalled'))
    expect(listener).toHaveBeenCalled()
    expect(lib.availableInstall()).toBeNull()
    expect(lib.currentOffer()).toBeNull()
    unsubscribe()
  })
})

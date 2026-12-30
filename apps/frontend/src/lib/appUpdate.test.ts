import { keepUnsaved } from '@pletyvo/core/unsaved'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CHECK_EVERY_MS,
  RELOAD_GUARD_MS,
  RELOADED_AT_KEY,
  STAYED_MS,
  VISIBLE_CHECK_MS,
  checkDue,
  hasUnsentText,
  mayReloadAgain,
  reloadAfterNavigation,
  reloadForUpdate,
  startAppUpdates,
  updateReady,
} from './appUpdate'

/** navigator.serviceWorker, as far as the module uses it. */
class FakeWorker extends EventTarget {
  controller: object | null
  registration = { update: vi.fn(() => Promise.resolve()) }
  register = vi.fn(() => Promise.resolve(this.registration))

  constructor(controlled: boolean) {
    super()
    this.controller = controlled ? {} : null
  }

  /** A new worker activates and claims the page (src/sw.ts). */
  takeOver() {
    this.controller = {}
    this.dispatchEvent(new Event('controllerchange'))
  }
}

let visibility: DocumentVisibilityState = 'visible'

function setVisibility(value: DocumentVisibilityState) {
  visibility = value
  document.dispatchEvent(new Event('visibilitychange'))
}

describe('startAppUpdates', () => {
  let worker: FakeWorker
  let reload: ReturnType<typeof vi.fn<() => void>>
  let stop = () => {}

  /** A page that loads with (or without) a worker in control. */
  async function open({ controlled = true } = {}) {
    worker = new FakeWorker(controlled)
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: worker })
    stop = startAppUpdates({ register: true, reload })
    // Let register() settle.
    await vi.advanceTimersByTimeAsync(0)
  }

  beforeEach(() => {
    vi.useFakeTimers()
    reload = vi.fn<() => void>()
    visibility = 'visible'
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
    sessionStorage.clear()
    document.body.innerHTML = ''
  })

  afterEach(() => {
    stop()
    Reflect.deleteProperty(navigator, 'serviceWorker')
    Reflect.deleteProperty(document, 'visibilityState')
    vi.useRealTimers()
  })

  it('registers /sw.js for the whole app', async () => {
    await open()
    expect(worker.register).toHaveBeenCalledWith('/sw.js', { scope: '/' })
  })

  it('does nothing when the first worker takes control of a page that had none', async () => {
    await open({ controlled: false })
    setVisibility('hidden')
    worker.takeOver()
    expect(updateReady()).toBe(false)
    expect(reload).not.toHaveBeenCalled()
  })

  it('counts a later new worker on that page as an update', async () => {
    await open({ controlled: false })
    worker.takeOver()
    worker.takeOver()
    expect(updateReady()).toBe(true)
  })

  it('shows the notice for a new version, and leaves a visible page as it is', async () => {
    await open()
    worker.takeOver()
    expect(updateReady()).toBe(true)
    await vi.advanceTimersByTimeAsync(CHECK_EVERY_MS * 3)
    expect(reload).not.toHaveBeenCalled()
  })

  it('reloads once the tab is hidden', async () => {
    await open()
    worker.takeOver()
    setVisibility('hidden')
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('reloads at once when the new version comes to a hidden tab', async () => {
    await open()
    setVisibility('hidden')
    worker.takeOver()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('keeps a hidden tab with something typed in it, for the next page or the button', async () => {
    document.body.innerHTML = '<textarea></textarea>'
    document.querySelector('textarea')!.value = 'Half a post'
    await open()
    worker.takeOver()
    setVisibility('hidden')
    expect(reload).not.toHaveBeenCalled()
    reloadAfterNavigation()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('keeps a hidden tab whose form marks a draft that is not text, such as picked pictures', async () => {
    document.body.innerHTML = '<form data-unsent="true"><input type="file"><select><option>Friends</option></select></form>'
    await open()
    worker.takeOver()
    setVisibility('hidden')
    expect(reload).not.toHaveBeenCalled()
    reloadForUpdate()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('keeps a page while something it does not show would be lost, hidden or on the way to another', async () => {
    let kept = true
    keepUnsaved(() => kept)
    await open()
    worker.takeOver()
    setVisibility('hidden')
    reloadAfterNavigation()
    expect(reload).not.toHaveBeenCalled()
    kept = false
    reloadAfterNavigation()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('does a full load on the next move to another page', async () => {
    await open()
    reloadAfterNavigation()
    expect(reload).not.toHaveBeenCalled()
    worker.takeOver()
    reloadAfterNavigation()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('reloads only once', async () => {
    await open()
    worker.takeOver()
    setVisibility('hidden')
    setVisibility('visible')
    setVisibility('hidden')
    reloadAfterNavigation()
    reloadForUpdate()
    worker.takeOver()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('reloads when asked again by a person who chose to stay the first time, with something unsent', async () => {
    await open()
    worker.takeOver()
    // The browser asked before it left the page (lib/askBeforeLeaving.ts), and the answer was no.
    reloadForUpdate()
    expect(reload).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(STAYED_MS)
    reloadForUpdate()
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it("doesn't reload by itself again within a minute of the last time, but the button still does", async () => {
    sessionStorage.setItem(RELOADED_AT_KEY, String(Date.now() - 1000))
    await open()
    worker.takeOver()
    setVisibility('hidden')
    reloadAfterNavigation()
    expect(reload).not.toHaveBeenCalled()
    expect(updateReady()).toBe(true)
    reloadForUpdate()
    expect(reload).toHaveBeenCalledTimes(1)
    expect(Number(sessionStorage.getItem(RELOADED_AT_KEY))).toBe(Date.now())
  })

  it('asks for a new version every hour', async () => {
    await open()
    await vi.advanceTimersByTimeAsync(CHECK_EVERY_MS - 1)
    expect(worker.registration.update).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(worker.registration.update).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(CHECK_EVERY_MS)
    expect(worker.registration.update).toHaveBeenCalledTimes(2)
  })

  it('asks again when the tab comes back, at most once in five minutes', async () => {
    await open()
    setVisibility('hidden')
    await vi.advanceTimersByTimeAsync(VISIBLE_CHECK_MS - 1)
    setVisibility('visible')
    // Registering just looked.
    expect(worker.registration.update).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    setVisibility('hidden')
    setVisibility('visible')
    expect(worker.registration.update).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(60_000)
    setVisibility('hidden')
    setVisibility('visible')
    expect(worker.registration.update).toHaveBeenCalledTimes(1)
  })

  it('counts the hourly check for the five minutes', async () => {
    await open()
    await vi.advanceTimersByTimeAsync(CHECK_EVERY_MS)
    expect(worker.registration.update).toHaveBeenCalledTimes(1)
    setVisibility('hidden')
    setVisibility('visible')
    expect(worker.registration.update).toHaveBeenCalledTimes(1)
  })

  it("doesn't register outside a built app", async () => {
    worker = new FakeWorker(true)
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: worker })
    stop = startAppUpdates({ register: false, reload })
    await vi.advanceTimersByTimeAsync(0)
    expect(worker.register).not.toHaveBeenCalled()
  })

  it('reloads once when a file of the old build is missing', async () => {
    await open()
    const first = new Event('vite:preloadError', { cancelable: true })
    window.dispatchEvent(first)
    expect(reload).toHaveBeenCalledTimes(1)
    // Handled: Vite doesn't throw the error.
    expect(first.defaultPrevented).toBe(true)
    window.dispatchEvent(new Event('vite:preloadError', { cancelable: true }))
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('lets the error through when the file is still missing after that reload', async () => {
    await open()
    window.dispatchEvent(new Event('vite:preloadError', { cancelable: true }))
    // The reloaded page.
    stop()
    await open()
    await vi.advanceTimersByTimeAsync(5000)
    const again = new Event('vite:preloadError', { cancelable: true })
    window.dispatchEvent(again)
    expect(reload).toHaveBeenCalledTimes(1)
    expect(again.defaultPrevented).toBe(false)
  })
})

describe('checkDue', () => {
  it('asks again after five minutes', () => {
    expect(checkDue(VISIBLE_CHECK_MS - 1, 0)).toBe(false)
    expect(checkDue(VISIBLE_CHECK_MS, 0)).toBe(true)
  })
})

describe('mayReloadAgain', () => {
  it('reloads when this tab never did, or did over a minute ago', () => {
    expect(mayReloadAgain(1000, null)).toBe(true)
    expect(mayReloadAgain(RELOAD_GUARD_MS + 1000, 1000)).toBe(true)
    expect(mayReloadAgain(RELOAD_GUARD_MS + 999, 1000)).toBe(false)
  })
})

describe('hasUnsentText', () => {
  const page = (html: string) => {
    const root = document.createElement('div')
    root.innerHTML = html
    return root
  }

  it('sees text typed in a field', () => {
    const root = page('<input type="search"><textarea></textarea>')
    expect(hasUnsentText(root)).toBe(false)
    root.querySelector('textarea')!.value = 'Hello'
    expect(hasUnsentText(root)).toBe(true)
    root.querySelector('textarea')!.value = '  '
    expect(hasUnsentText(root)).toBe(false)
    root.querySelector('input')!.value = 'olena'
    expect(hasUnsentText(root)).toBe(true)
  })

  it('leaves out fields nobody types in', () => {
    expect(
      hasUnsentText(
        page(
          '<input type="checkbox" value="on"><input type="hidden" value="x"><input type="radio" value="a">' +
            '<input value="read only" readonly><textarea disabled>off</textarea>',
        ),
      ),
    ).toBe(false)
  })

  it('sees text in an editable element', () => {
    expect(hasUnsentText(page('<div contenteditable="true">Hi</div>'))).toBe(true)
    expect(hasUnsentText(page('<div contenteditable="false">Hi</div>'))).toBe(false)
  })

  it('sees a form that marks its draft as unsent', () => {
    expect(hasUnsentText(page('<form data-unsent="true"><input type="file"></form>'))).toBe(true)
    expect(hasUnsentText(page('<form><input type="file"></form>'))).toBe(false)
  })
})

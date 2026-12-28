import { useSyncExternalStore } from 'react'

/** Less than any on-screen keyboard takes, more than a browser's own bars do. */
const KEYBOARD_MIN_PX = 150

/** Zoomed in, a part of the page is in view with no keyboard too: that isn't told as one. */
const isKeyboardOpen = (view: VisualViewport) =>
  view.scale <= 1.01 && document.documentElement.clientHeight - view.height >= KEYBOARD_MIN_PX

function onViewResize(listener: () => void) {
  const view = window.visualViewport
  view?.addEventListener('resize', listener)
  return () => view?.removeEventListener('resize', listener)
}

/** Whether an on-screen keyboard covers a part of the page now. */
export const keyboardIsOpen = () => !!window.visualViewport && isKeyboardOpen(window.visualViewport)

/** The same, for what shows by it. */
export const useKeyboardOpen = () => useSyncExternalStore(onViewResize, keyboardIsOpen)

/** The part of the window an open on-screen keyboard leaves in view, counted as `getBoundingClientRect` and `clientY` are. Null with none open. */
export function partAboveKeyboard(): { top: number; bottom: number } | null {
  const view = window.visualViewport
  if (!view || !isKeyboardOpen(view)) return null
  // Not `offsetTop`: Safari on iOS 27 has that move in `scrollY` too (see below).
  const top = view.pageTop - window.scrollY
  return { top, bottom: top + view.height }
}

/**
 * Tells `box` which part of the page an open on-screen keyboard leaves in
 * view: `data-keyboard`, with `--visible-shift` (how far the box moves to be
 * at the top of that part) and `--visible-h` for its styles.
 * The page doesn't get shorter for the keyboard (`100dvh` stays as it was):
 * the browser moves it up instead, and what is at its top goes out of view.
 *
 * The styles move the box with `position: relative`, which it has with the
 * keyboard closed too. Made `fixed` as the keyboard opens, it loses the place
 * of what scrolls in it on iPhones.
 * Returns what stops it.
 */
export function fitAboveKeyboard(box: HTMLElement): () => void {
  const view = window.visualViewport
  if (!view) return () => {}
  const release = () => {
    box.removeAttribute('data-keyboard')
    box.style.removeProperty('--visible-shift')
    box.style.removeProperty('--visible-h')
  }
  const fit = () => {
    if (!isKeyboardOpen(view)) return release()
    box.setAttribute('data-keyboard', '')
    box.style.setProperty('--visible-h', `${view.height}px`)
    // Where it is without the shift it may have already. Measured at its new
    // height: a page that was scrolled may have nothing left to scroll.
    const shifted = parseFloat(getComputedStyle(box).top) || 0
    // Both counted from the top of the page. Safari on iOS 27 tells the move
    // for the keyboard as scrolling of the page and in `offsetTop` as well:
    // `offsetTop` with a place on the screen would count it twice.
    const top = box.getBoundingClientRect().top + window.scrollY - shifted
    box.style.setProperty('--visible-shift', `${view.pageTop - top}px`)
  }
  fit()
  view.addEventListener('resize', fit)
  view.addEventListener('scroll', fit)
  return () => {
    view.removeEventListener('resize', fit)
    view.removeEventListener('scroll', fit)
    release()
  }
}

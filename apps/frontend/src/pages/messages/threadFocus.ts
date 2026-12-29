/**
 * Gives focus to the thread itself, for what had it and goes from the page:
 * so the keyboard goes on from there, not from the top of the page.
 */
export function focusThread(scroller: HTMLElement) {
  scroller.tabIndex = -1
  scroller.addEventListener('blur', () => scroller.removeAttribute('tabindex'), { once: true })
  scroller.focus({ preventScroll: true })
}

/** Less than any on-screen keyboard takes, more than a browser's own bars do. */
const KEYBOARD_MIN_PX = 150

/**
 * Tells `box` which part of the page an open on-screen keyboard leaves in
 * view: `data-keyboard`, with `--visible-top` and `--visible-h` for its styles.
 * The page doesn't get shorter for the keyboard (`100dvh` stays as it was):
 * the browser moves it up instead, and what is at its top goes out of view.
 * Returns what stops it.
 */
export function fitAboveKeyboard(box: HTMLElement): () => void {
  const view = window.visualViewport
  if (!view) return () => {}
  const release = () => {
    box.removeAttribute('data-keyboard')
    box.style.removeProperty('--visible-top')
    box.style.removeProperty('--visible-h')
  }
  const fit = () => {
    // Zoomed in, a part of the page is in view with no keyboard too: left alone.
    const zoomed = view.scale > 1.01
    if (zoomed || document.documentElement.clientHeight - view.height < KEYBOARD_MIN_PX) return release()
    box.setAttribute('data-keyboard', '')
    box.style.setProperty('--visible-top', `${view.offsetTop}px`)
    box.style.setProperty('--visible-h', `${view.height}px`)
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

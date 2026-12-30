import { watchLeaving } from '@pletyvo/core/unsaved'

const askFirst = (event: BeforeUnloadEvent) => event.preventDefault()

/** Listens only while there is something to lose: browsers keep a page with such a listener out of their back cache. */
function listen(ask: boolean) {
  if (ask) window.addEventListener('beforeunload', askFirst)
  else window.removeEventListener('beforeunload', askFirst)
}

/**
 * Closing or reloading the page asks first while something would be lost
 * (core's unsaved.ts). The browser shows the question, in its own words.
 * Called once, from main.tsx. Returns a function that stops it (tests).
 */
export function askBeforeLeaving(): () => void {
  const stop = watchLeaving(listen)
  return () => {
    stop()
    listen(false)
  }
}

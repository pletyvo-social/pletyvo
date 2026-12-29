import { useSyncExternalStore } from 'react'
import { holdUpdates } from './appUpdate'
import { onSignedOut } from './session'

/*
 * The server's rules as an administrator typed them and hasn't saved. Kept
 * while the rest of the app is open, so a look at someone's profile doesn't
 * lose them; in memory only, and gone when the person signs out. Closing or
 * reloading the page asks first while there is something to save, and the
 * app doesn't reload by itself for a new version.
 */

export type RulesDraft = {
  text: string
  /** Whether saving would change the published rules: a blank line typed doesn't. */
  changed: boolean
}

let draft: RulesDraft | null = null
const listeners = new Set<() => void>()

const unsaved = () => draft?.changed ?? false
const askFirst = (event: BeforeUnloadEvent) => event.preventDefault()

/** Keeps what is typed; null once it is saved or given up. */
export function setRulesDraft(next: RulesDraft | null): void {
  draft = next
  // Listens only while there is something to lose: browsers keep a page with such a listener out of their back cache.
  if (unsaved()) window.addEventListener('beforeunload', askFirst)
  else window.removeEventListener('beforeunload', askFirst)
  for (const listener of listeners) listener()
}

onSignedOut(() => setRulesDraft(null))
holdUpdates(unsaved)

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const useRulesDraft = (): RulesDraft | null => useSyncExternalStore(subscribe, () => draft)

import { useEffect, useSyncExternalStore } from 'react'
import { holdUpdates } from './appUpdate'
import { saveRules } from './serverRules'
import { onSignedOut, sessionGeneration } from './session'

/*
 * The server's rules as an administrator typed them and hasn't saved, and
 * the save of them. Both outlive the Rules tab: a look at someone's profile
 * neither loses the draft nor leaves a save without anyone to hear how it
 * went. In memory only, and gone when the person signs out. Closing or
 * reloading the page asks first while there is something to save, and the
 * app doesn't reload by itself for a new version.
 */

export type RulesDraft = {
  text: string
  /** Whether saving would change the published rules: a blank line typed doesn't. */
  changed: boolean
}

export type RulesEdit = {
  draft: RulesDraft | null
  /** While it runs nothing is typed, so no later draft can be lost to it, nor a second save race it. */
  saving: boolean
  /** Why the last save of this draft failed; null when it didn't. */
  error: unknown
  /** The rules as saved since the tab was opened: newer than what it loaded. */
  stored: string[] | null
}

const NOTHING: RulesEdit = { draft: null, saving: false, error: null, stored: null }

let edit = NOTHING
const listeners = new Set<() => void>()

const unsaved = () => edit.draft?.changed ?? false
const askFirst = (event: BeforeUnloadEvent) => event.preventDefault()

function change(to: Partial<RulesEdit>): void {
  edit = { ...edit, ...to }
  // Listens only while there is something to lose: browsers keep a page with such a listener out of their back cache.
  if (unsaved()) window.addEventListener('beforeunload', askFirst)
  else window.removeEventListener('beforeunload', askFirst)
  for (const listener of listeners) listener()
}

onSignedOut(() => change(NOTHING))
holdUpdates(unsaved)

/** Keeps what is typed; null once it is given up. */
export function setRulesDraft(draft: RulesDraft | null): void {
  change({ draft, error: null })
}

/** Publishes `rules`, the ones in the draft. How it went is in the edit, for whichever page shows it by then. */
export async function saveRulesDraft(rules: string[]): Promise<void> {
  const signIn = sessionGeneration()
  change({ saving: true, error: null })
  let outcome: Partial<RulesEdit>
  try {
    outcome = { draft: null, stored: await saveRules(rules) }
  } catch (error) {
    outcome = { error }
  }
  // After a sign-out the edit is someone else's.
  if (sessionGeneration() === signIn) change({ ...outcome, saving: false })
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The edit, for the Rules tab. */
export function useRulesEdit(): RulesEdit {
  // The tab loads the rules as it opens: what was saved before that may be older.
  useEffect(() => {
    if (edit.stored) change({ stored: null })
  }, [])
  return useSyncExternalStore(subscribe, () => edit)
}

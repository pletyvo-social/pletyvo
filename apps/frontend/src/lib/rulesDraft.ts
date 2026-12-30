import { useEffect } from 'react'
import { createStore, useStore } from 'zustand'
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

const edit = createStore<RulesEdit>()(() => NOTHING)

const unsaved = () => edit.getState().draft?.changed ?? false
const askFirst = (event: BeforeUnloadEvent) => event.preventDefault()

// Listens only while there is something to lose: browsers keep a page with such a listener out of their back cache.
edit.subscribe(() => {
  if (unsaved()) window.addEventListener('beforeunload', askFirst)
  else window.removeEventListener('beforeunload', askFirst)
})

onSignedOut(() => edit.setState(NOTHING))
holdUpdates(unsaved)

/** Keeps what is typed; null once it is given up. */
export function setRulesDraft(draft: RulesDraft | null): void {
  edit.setState({ draft, error: null })
}

/** Publishes `rules`, the ones in the draft. How it went is in the edit, for whichever page shows it by then. */
export async function saveRulesDraft(rules: string[]): Promise<void> {
  const signIn = sessionGeneration()
  edit.setState({ saving: true, error: null })
  let outcome: Partial<RulesEdit>
  try {
    outcome = { draft: null, stored: await saveRules(rules) }
  } catch (error) {
    outcome = { error }
  }
  // After a sign-out the edit is someone else's.
  if (sessionGeneration() === signIn) edit.setState({ ...outcome, saving: false })
}

/** The edit, for the Rules tab. */
export function useRulesEdit(): RulesEdit {
  // The tab loads the rules as it opens: what was saved before that may be older.
  useEffect(() => {
    if (edit.getState().stored) edit.setState({ stored: null })
  }, [])
  return useStore(edit)
}

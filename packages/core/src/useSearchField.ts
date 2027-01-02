import { useEffect, useEffectEvent, useState } from 'react'
import { addressOf, type SearchTab } from './search'

/** How long typing pauses before the results follow (not for addresses: those wait to be asked for). */
const TYPING_PAUSE_MS = 350

/**
 * The field of the search page, which shows what is found for `q`: names and
 * words follow the typing, an address is asked of its server only once
 * `submit()` is called. `show` has the page look for something else.
 */
export function useSearchField(q: string, tab: SearchTab, show: (q: string, tab: SearchTab) => void) {
  const [text, setText] = useState(q)
  const [shownQ, setShownQ] = useState(q)

  // Something else changed what the page looks for: show that here. Not when
  // this field's own typing did: the page has it trimmed, and a space typed
  // before a pause must stay.
  if (q !== shownQ) {
    setShownQ(q)
    if (text.trim() !== q) setText(q)
  }

  const follow = useEffectEvent(() => show(text.trim(), tab))
  useEffect(() => {
    if (text.trim() === q || addressOf(text)) return
    const timer = setTimeout(follow, TYPING_PAUSE_MS)
    return () => clearTimeout(timer)
  }, [text, q, tab])

  return {
    text,
    setText,
    submit: () => show(text.trim(), tab),
    /** What the page looks for is an address. */
    address: addressOf(q),
    /** An address that is typed, but not asked for yet. */
    pending: addressOf(text) && text.trim() !== q ? text.trim() : null,
  }
}

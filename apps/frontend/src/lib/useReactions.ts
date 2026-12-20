import { useRef, useState } from 'react'
import { applyReaction, type ReactionCount, setReaction } from './reactions'

/**
 * The reactions to a comment and the viewer's: a pick shows at once, goes
 * to the server, and what it answers is shown; refused, the reactions go
 * back as they were, and `failed` says so until the next pick. Picking
 * one's own emoji again takes it back. Only the last request's answer
 * counts.
 */
export function useReactions(commentId: string, initial: ReactionCount[]) {
  const [items, setItems] = useState(initial)
  const [failed, setFailed] = useState(false)
  const latest = useRef(0)
  const mine = items.find((item) => item.mine)?.emoji ?? null
  return {
    items,
    mine,
    failed,
    set(picked: string | null) {
      const emoji = picked === mine ? null : picked
      const before = items
      setItems(applyReaction(items, emoji))
      setFailed(false)
      const request = ++latest.current
      setReaction(commentId, emoji).then(
        (view) => {
          if (request === latest.current) setItems(view.items)
        },
        () => {
          if (request !== latest.current) return
          setItems(before)
          setFailed(true)
        },
      )
    },
  }
}

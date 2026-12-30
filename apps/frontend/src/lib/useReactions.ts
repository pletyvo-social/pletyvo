import type { ReactionCount } from '@pletyvo/types'
import { useRef, useState } from 'react'
import { applyReaction, setReaction } from './reactions'

const mineOf = (items: ReactionCount[]) => items.find((item) => item.mine)?.emoji ?? null

/**
 * The reactions to a comment and the viewer's: a pick shows at once and
 * goes to the server. Requests go one at a time, so a later pick can't
 * reach the server before an earlier one, and only the last wanted state
 * is sent after it. Refused, the reactions go back to what the server last
 * took, and `failed` says so until the next pick. Picking one's own emoji
 * again takes it back. A partial answer (the comment's server was silent)
 * leaves the counts known before, with the pick in them.
 */
export function useReactions(commentId: string, initial: ReactionCount[]) {
  const [items, setItems] = useState(initial)
  const [failed, setFailed] = useState(false)
  /** The server's reactions, as it last answered. */
  const server = useRef(initial)
  /** The viewer's own, as the server holds it: what was last sent and taken. */
  const held = useRef(mineOf(initial))
  const wanted = useRef(mineOf(initial))
  const running = useRef(false)
  const show = () => setItems(wanted.current === mineOf(server.current) ? server.current : applyReaction(server.current, wanted.current))

  const run = async () => {
    running.current = true
    try {
      while (wanted.current !== held.current) {
        const target = wanted.current
        const view = await setReaction(commentId, target)
        held.current = target
        server.current = view.partial ? applyReaction(server.current, target) : view.items
        show()
      }
    } catch {
      wanted.current = held.current
      show()
      setFailed(true)
    } finally {
      running.current = false
    }
  }

  const mine = mineOf(items)
  return {
    items,
    mine,
    failed,
    set(picked: string | null) {
      wanted.current = picked === mine ? null : picked
      setFailed(false)
      show()
      if (!running.current) void run()
    },
  }
}

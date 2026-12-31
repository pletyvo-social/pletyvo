import type { ReactionCount } from '@pletyvo/types'
import { applyReaction, setReaction } from './reactions'
import { choiceHook } from './useChoice'

const mineOf = (items: ReactionCount[]) => items.find((item) => item.mine)?.emoji ?? null

const useReaction = choiceHook<ReactionCount[], string | null>({
  choiceIn: mineOf,
  withChoice: applyReaction,
  async send(commentId, emoji) {
    const { items, partial } = await setReaction(commentId, emoji)
    // The comment's server was silent: the counts known before stay, with the pick in them.
    return partial ? undefined : items
  },
})

/**
 * The reactions to a comment and the viewer's: a pick shows at once and goes
 * to the server. Refused, the reactions go back to what the server last took,
 * and `failed` says so until the next pick. Picking one's own emoji again takes
 * it back.
 */
export function useReactions(commentId: string, reactions: ReactionCount[]) {
  const { view: items, failed, want } = useReaction(commentId, reactions)
  const mine = mineOf(items)
  return { items, mine, failed, set: (picked: string | null) => want(picked === mine ? null : picked) }
}

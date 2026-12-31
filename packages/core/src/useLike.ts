import type { Likes } from '@pletyvo/types'
import type { Rules } from './choiceSync'
import { setLiked } from './posts'
import { choiceHook } from './useChoice'

export const likeRules: Rules<Likes, boolean> = {
  choiceIn: ({ liked }) => liked,
  withChoice: (likes, liked) => ({
    liked,
    count: Math.max(0, likes.count + (liked === likes.liked ? 0 : liked ? 1 : -1)),
  }),
}

const useLiked = choiceHook({ ...likeRules, send: (id, liked) => setLiked(id, liked) })

/**
 * The like button's state for a post or a comment: shows a click at once,
 * sends it in the background and goes back if the server says no.
 * `failed` stays set until the next click.
 */
export function useLike(id: string, likes: Likes) {
  const { view, failed, want } = useLiked(id, likes)
  return { ...view, failed, toggle: () => want(!view.liked) }
}

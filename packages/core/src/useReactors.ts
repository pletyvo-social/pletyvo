import { useList } from './query/useList'
import { fetchReactors } from './reactions'

/** Everyone who reacted to a comment, each with their emoji, the newest first. */
export const useReactors = (commentId: string) =>
  useList(['reactors', commentId], {
    first: () => fetchReactors(commentId),
    next: (cursor) => fetchReactors(commentId, cursor),
    idOf: ({ actor }) => actor.id,
  })

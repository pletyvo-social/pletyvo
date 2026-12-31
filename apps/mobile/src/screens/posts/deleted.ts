import { deletePost } from '@pletyvo/core/posts'
import type { Post } from '@pletyvo/types'
import { useEffect, useEffectEvent } from 'react'
import { forgetComments } from './forms'

type Remove = (post: Post) => void

/** The lists of posts on the pages that are open, also under the one in view. */
const lists = new Set<Remove>()

/** Deletes a post, here and in every list that shows it: a page that one comes back to is the one that was left. */
export async function deleteEverywhere(post: Post): Promise<void> {
  await deletePost(post)
  forgetComments(post.id)
  for (const remove of lists) remove(post)
}

/** For a list of posts: a post was deleted, maybe on another page. */
export function useDeleted(remove: Remove): void {
  const removed = useEffectEvent(remove)
  useEffect(() => {
    const list: Remove = (post) => removed(post)
    lists.add(list)
    return () => void lists.delete(list)
  }, [])
}

import { useEffect, useRef, useState } from 'react'
import { createLikeSync, type LikeSync } from './likeSync'
import { setLiked, type Likes } from './posts'

/**
 * The like button's state for a post or a comment: shows a click at once,
 * sends it in the background and goes back if the server says no.
 * `failed` stays set until the next click.
 */
export function useLike(id: string, initial: Likes) {
  const [view, setView] = useState(initial)
  const [failed, setFailed] = useState(false)
  const sync = useRef<LikeSync | null>(null)

  useEffect(() => {
    sync.current = createLikeSync({
      initial,
      send: (liked) => setLiked(id, liked),
      onChange: setView,
      onError: () => setFailed(true),
    })
    // Only a different post or comment starts over; a refetched one keeps what the viewer did.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  return {
    ...view,
    failed,
    toggle() {
      setFailed(false)
      sync.current?.want(!view.liked)
    },
  }
}

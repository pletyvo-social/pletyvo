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
  const [seen, setSeen] = useState(id)
  const sync = useRef<LikeSync | null>(null)

  // Another post or comment starts over (React redoes this render at once).
  if (seen !== id) {
    setSeen(id)
    setView(initial)
    setFailed(false)
  }

  useEffect(() => {
    // What an old post's requests still report is dropped; a refetched
    // one keeps what the viewer did.
    let current = true
    sync.current = createLikeSync({
      initial,
      send: (liked) => setLiked(id, liked),
      onChange: (next) => current && setView(next),
      onError: () => current && setFailed(true),
    })
    return () => {
      current = false
    }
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

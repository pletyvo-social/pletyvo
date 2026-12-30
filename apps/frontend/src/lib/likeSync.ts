import type { Likes } from '@pletyvo/types'

/**
 * The like of one post or comment, kept in step with the server. The screen
 * shows what the viewer asked for at once; requests go one at a time, so
 * clicking while one is on its way never starts a second. Only the last
 * wanted state is sent, and nothing is sent when the server already has it.
 */
export type LikeSync = {
  /** What to show now: the server's last answer with the viewer's wish applied. */
  readonly view: Likes
  /** The viewer wants it liked (true) or not (false). */
  want(liked: boolean): void
  /** A request is on its way or still to be sent. */
  readonly busy: boolean
}

type Options = {
  initial: Likes
  /** Sends the wanted state; answers with the server's likes, or nothing. */
  send: (liked: boolean) => Promise<Likes | void>
  /** The `view` changed. */
  onChange: (view: Likes) => void
  /** A request failed; `view` is back to the server's last known state. */
  onError: () => void
  /** Nothing is on its way any more (after the last `onChange` or `onError`). */
  onSettled?: () => void
}

export function createLikeSync({ initial, send, onChange, onError, onSettled }: Options): LikeSync {
  let server = initial
  let wanted = initial.liked
  let running = false

  // The server's count, moved by one when `liked` differs from its state.
  const moved = (liked: boolean): Likes => ({
    liked,
    count: Math.max(0, server.count + (liked === server.liked ? 0 : liked ? 1 : -1)),
  })
  const show = () => moved(wanted)

  async function run() {
    running = true
    try {
      while (wanted !== server.liked) {
        const target = wanted
        const answer = await send(target)
        // Without counts in the answer, the sent state is the server's now.
        server = answer ?? moved(target)
        onChange(show())
      }
    } catch {
      wanted = server.liked
      running = false
      onChange(show())
      onError()
      onSettled?.()
      return
    }
    running = false
    onSettled?.()
  }

  return {
    get view() {
      return show()
    },
    get busy() {
      return running
    },
    want(liked) {
      wanted = liked
      onChange(show())
      if (!running) void run()
    },
  }
}

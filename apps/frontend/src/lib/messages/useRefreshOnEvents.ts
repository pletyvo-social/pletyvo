import { useEffect, useEffectEvent } from 'react'
import { type MessageEvent, onMessageEvent } from './events'

/** Read again at most this often while events come in a burst. */
const SETTLE_MS = 300

/**
 * Reads the list `of` again when the live stream says something that
 * `matters` to it: once, when a burst of events is over. An event from
 * before another list was opened is dropped, as that one is being read.
 */
export function useRefreshOnEvents(of: string, refresh: () => Promise<void>, matters: (event: MessageEvent) => boolean): void {
  const heard = useEffectEvent(matters)
  const settled = useEffectEvent(refresh)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const off = onMessageEvent((event) => {
      if (!heard(event)) return
      clearTimeout(timer)
      timer = setTimeout(() => void settled(), SETTLE_MS)
    })
    return () => {
      clearTimeout(timer)
      off()
    }
  }, [of])
}

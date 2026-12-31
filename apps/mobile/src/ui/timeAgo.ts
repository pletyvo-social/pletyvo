import { useFormatRelative } from '@pletyvo/core/time'
import { useSyncExternalStore } from 'react'
import { visible } from '../device/visible'

const MINUTE = 60_000

/** The same number all through a minute. */
const minute = () => Math.floor(Date.now() / MINUTE)

/** Tells of each minute while the app is in view, and when it comes back. */
function everyMinute(tell: () => void) {
  const clock = setInterval(() => visible.now() && tell(), MINUTE)
  const stop = visible.onChange(() => visible.now() && tell())
  return () => {
    clearInterval(clock)
    stop()
  }
}

/** Says "2 hours ago", which the end of a line doesn't break. */
export function useFormatAgo() {
  const formatRelative = useFormatRelative()
  return (iso: string) => formatRelative(iso).replaceAll(' ', '\u00a0')
}

/**
 * As above, and right for as long as it is shown: the app stays open for
 * days, and so does what is in it. Whatever uses this is drawn anew each
 * minute, so it is for a part with little more than the time in it.
 */
export function useTimeAgo(iso: string): string {
  const formatAgo = useFormatAgo()
  useSyncExternalStore(everyMinute, minute)
  return formatAgo(iso)
}

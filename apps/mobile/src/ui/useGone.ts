import { ApiError } from '@pletyvo/api-client/api'
import { useState } from 'react'

const isMissing = (error: unknown) => error instanceof ApiError && error.status === 404

/**
 * For a page about something that may go while it is open: deleted, or hidden
 * from this person. What was there isn't shown any longer then. `failure` is
 * why it couldn't be read at first; `again` reads it once more.
 */
export function useGone(failure: unknown, again: () => Promise<unknown>) {
  const [gone, setGone] = useState(false)
  return {
    gone: gone || isMissing(failure),
    async refresh() {
      try {
        await again()
      } catch (error) {
        if (!isMissing(error)) throw error
        setGone(true)
      }
    },
  }
}

import { ApiError } from '@pletyvo/api-client/api'
import { useState } from 'react'
import { openConversation } from './api'
import { isNotFederated, messagingErrorText } from './errors'

type Options = {
  /** They are on another server. */
  remote: boolean
  /** Goes to a page of the app. */
  open: (path: string) => void
}

/** Opens the conversation with someone, made if new, or says why it can't. */
export function useWriteTo(handle: string, { remote, open }: Options) {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<unknown>(null)
  return {
    busy,
    error: failure === null ? '' : messagingErrorText(failure, { remote }),
    /** The user's own profile is hidden from other servers: a way to that setting helps. */
    hidden: isNotFederated(failure),
    async write(): Promise<void> {
      setBusy(true)
      setFailure(null)
      try {
        open(`/messages/${(await openConversation(handle)).id}`)
      } catch (error) {
        // Messages not turned on here yet: their page leads through it.
        if (error instanceof ApiError && error.code === 'E2EE_SETUP_REQUIRED') open('/messages')
        else setFailure(error)
      } finally {
        setBusy(false)
      }
    },
  }
}

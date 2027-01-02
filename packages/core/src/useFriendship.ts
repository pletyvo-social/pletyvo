import { errorText } from '@pletyvo/api-client/api'
import type { Friendship } from '@pletyvo/types'
import { useState } from 'react'
import { acceptFriend, askFriend, dropFriendRequest, refreshFriendSummary, unfriend } from './friends'

/**
 * The steps from where the user stands with someone. Each answers whether it
 * went through; `onChange` hears where that leaves the two, and `error` says
 * why it didn't.
 */
export function useFriendship(handle: string, friendship: Friendship, onChange: (friendship: Friendship) => void) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function take(step: () => Promise<Friendship>): Promise<boolean> {
    setBusy(true)
    setError('')
    try {
      onChange(await step())
      void refreshFriendSummary()
      return true
    } catch (failure) {
      setError(errorText(failure))
      return false
    } finally {
      setBusy(false)
    }
  }

  return {
    busy,
    error,
    ask: () => take(async () => (await askFriend(handle)).friendship),
    accept: () => take(async () => (await acceptFriend(handle)).friendship),
    /** Turns down their request, or takes back the user's own. */
    drop: () =>
      take(async () => {
        await dropFriendRequest(handle, friendship === 'incoming' ? 'incoming' : 'outgoing')
        return 'none'
      }),
    end: () =>
      take(async () => {
        await unfriend(handle)
        return 'none'
      }),
  }
}

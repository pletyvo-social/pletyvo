import { refreshSession } from '@pletyvo/api-client/api'
import { accessToken, knownSignedOut } from '@pletyvo/api-client/session'
import { useEffect, useState } from 'react'

/**
 * Whether someone is signed in, for the signed-out pages. With no access
 * token in memory (a reload, a new tab) the refresh cookie says who it is,
 * unless this tab was just told that nobody is (signing out, or a page of
 * the app that sent them here). When it can't be asked, or another account
 * signed in in another tab, the answer is no: signing in here is a way on
 * from both.
 *
 * Asked once, as the page opens.
 */
export function useSignedIn(): 'checking' | 'in' | 'out' {
  const [state, setState] = useState<'checking' | 'in' | 'out'>(() => (accessToken() ? 'in' : knownSignedOut() ? 'out' : 'checking'))

  useEffect(() => {
    if (state !== 'checking') return
    let live = true
    refreshSession().then(
      (token) => {
        if (live) setState(token ? 'in' : 'out')
      },
      () => {
        if (live) setState('out')
      },
    )
    return () => {
      live = false
    }
  }, [state])

  return state
}

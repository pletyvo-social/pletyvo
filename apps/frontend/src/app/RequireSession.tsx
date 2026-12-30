import { errorText, refreshSession } from '@pletyvo/api-client/api'
import { accessToken, onSignedOut } from '@pletyvo/api-client/session'
import { useEffect, useState, type ReactNode } from 'react'
import { Navigate, useLocation } from 'react-router'
import { LoadState } from '../components/LoadState'
import type { ReturnState } from '../lib/returnTo'

/** `out`: the sign-in ended on its own; `signedOut`: the person signed out. */
type State = 'checking' | 'in' | 'out' | 'signedOut' | 'failed'

/**
 * The app's pages need a sign-in. With no access token in memory (a reload,
 * a new tab) the refresh cookie gets one; when that sign-in has ended, the
 * person goes to /login and comes back here afterwards. After signing out
 * on purpose there is nothing to come back to: whoever signs in next starts
 * at the feed.
 */
export function RequireSession({ children }: { children: ReactNode }) {
  const location = useLocation()
  const [state, setState] = useState<State>(() => (accessToken() ? 'in' : 'checking'))
  const [failure, setFailure] = useState<string>()

  useEffect(() => onSignedOut((reason) => setState(reason === 'signedOut' ? 'signedOut' : 'out')), [])

  useEffect(() => {
    if (state !== 'checking') return
    let live = true
    refreshSession().then(
      (token) => {
        if (live) setState(token ? 'in' : 'out')
      },
      (error: unknown) => {
        if (!live) return
        // Unreachable, or another account signed in in another tab: each says what to do.
        setFailure(errorText(error))
        setState('failed')
      },
    )
    return () => {
      live = false
    }
  }, [state])

  if (state === 'in') return children
  if (state === 'signedOut') return <Navigate to="/login" replace />
  if (state === 'out') {
    const from = location.pathname + location.search + location.hash
    return <Navigate to="/login" replace state={{ from } satisfies ReturnState} />
  }
  return <LoadState failed={state === 'failed'} message={failure} onRetry={() => setState('checking')} />
}

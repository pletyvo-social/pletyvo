import { useEffect, useState, type ReactNode } from 'react'
import { Navigate, useLocation } from 'react-router'
import { LoadState } from '../components/LoadState'
import { refreshSession } from '../lib/api'
import type { ReturnState } from '../lib/returnTo'
import { accessToken, onSignedOut } from '../lib/session'

type State = 'checking' | 'in' | 'out' | 'failed'

/**
 * The app's pages need a sign-in. With no access token in memory (a reload,
 * a new tab) the refresh cookie gets one; when that sign-in has ended, the
 * person goes to /login and comes back here afterwards.
 */
export function RequireSession({ children }: { children: ReactNode }) {
  const location = useLocation()
  const [state, setState] = useState<State>(() => (accessToken() ? 'in' : 'checking'))

  useEffect(() => onSignedOut(() => setState('out')), [])

  useEffect(() => {
    if (state !== 'checking') return
    let live = true
    refreshSession().then(
      (token) => {
        if (live) setState(token ? 'in' : 'out')
      },
      () => {
        if (live) setState('failed')
      },
    )
    return () => {
      live = false
    }
  }, [state])

  if (state === 'in') return children
  if (state === 'out') {
    const from = location.pathname + location.search + location.hash
    return <Navigate to="/login" replace state={{ from } satisfies ReturnState} />
  }
  return <LoadState failed={state === 'failed'} onRetry={() => setState('checking')} />
}

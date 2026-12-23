import { useEffect, useState } from 'react'
import { Navigate, Outlet } from 'react-router'
import { LoadState } from '../components/LoadState'
import { refreshSession } from '../lib/api'
import { accessToken, knownSignedOut } from '../lib/session'

/**
 * Signing in and up are for people who aren't signed in: anyone else goes to
 * the feed. With no access token in memory (a reload, a new tab) the refresh
 * cookie says who it is, unless this tab was just told that nobody is
 * (signing out, or a page of the app that sent them here). When it can't be asked, or another account signed
 * in in another tab, the form shows: signing in here is a way on from both.
 *
 * Asked once, as the pages open: after signing in there, the page itself
 * leads back to where the person came from (`returnPath()`).
 */
export function RequireSignedOut() {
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

  if (state === 'in') return <Navigate to="/feed" replace />
  if (state === 'out') return <Outlet />
  return <LoadState failed={false} onRetry={() => undefined} />
}

import { Navigate, Outlet } from 'react-router'
import { LoadState } from '../components/LoadState'
import { useSignedIn } from './useSignedIn'

/**
 * Signing in and up are for people who aren't signed in: anyone else goes to
 * the feed.
 *
 * Asked once, as the pages open: after signing in there, the page itself
 * leads back to where the person came from (`returnPath()`).
 */
export function RequireSignedOut() {
  const state = useSignedIn()
  if (state === 'in') return <Navigate to="/feed" replace />
  if (state === 'out') return <Outlet />
  return <LoadState failed={false} onRetry={() => undefined} />
}

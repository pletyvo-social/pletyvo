import { useMyProfile } from '@pletyvo/core/myProfile'
import type { ReactNode } from 'react'
import { Navigate } from 'react-router'

/**
 * The administrators' pages: anyone else goes to the feed. Only a guide for
 * the app; the server refuses them anyway (`AdminGuard`).
 */
export function RequireAdmin({ children }: { children: ReactNode }) {
  const { profile } = useMyProfile()
  return profile.admin ? children : <Navigate to="/feed" replace />
}

import { type ReactNode, useMemo } from 'react'
import { type CommentIdentities, IdentityContext } from '../lib/groupIdentities'

/** Lets the comment forms under a group's posts write as its identities too. */
export function IdentityProvider({ wallId, identities, children }: CommentIdentities & { children?: ReactNode }) {
  const value = useMemo(() => ({ wallId, identities }), [wallId, identities])
  return <IdentityContext value={value}>{children}</IdentityContext>
}


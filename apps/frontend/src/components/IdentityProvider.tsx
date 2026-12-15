import { type ReactNode, useMemo } from 'react'
import { type CommentIdentities, IdentityContext } from '../lib/groupIdentities'

/** Lets the comment forms under a group's posts write as its identities too, as last chosen there. */
export function IdentityProvider({
  wallId,
  identities,
  chosen,
  choose,
  waiting = false,
  children,
}: CommentIdentities & { children?: ReactNode }) {
  const value = useMemo(
    () => ({ wallId, identities, chosen, choose, waiting }),
    [wallId, identities, chosen, choose, waiting],
  )
  return <IdentityContext value={value}>{children}</IdentityContext>
}


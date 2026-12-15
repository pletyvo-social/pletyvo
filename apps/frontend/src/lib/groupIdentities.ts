import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { useMyProfile } from './myProfile'
import { identitiesOf, type Identity, myPersonas, type Persona, rememberedIdentity, rememberIdentity } from './personas'
import type { GroupView } from './views'

/** Whom the user may write as in one group, and whom they chose. */
export type GroupIdentities = {
  identities: Identity[]
  chosen: Identity
  choose: (key: string) => void
}

/**
 * The user, their personas there and, for a moderator, the group: for an
 * active member of `group` (none loaded yet: the user alone). The choice is
 * remembered per group, on this device.
 */
export function useGroupIdentities(slug: string, group: GroupView | null): GroupIdentities {
  const { profile } = useMyProfile()
  const [personas, setPersonas] = useState<Persona[]>([])
  const [key, setKey] = useState<string | null>(null)
  const active = group?.membership?.status === 'active'

  useEffect(() => {
    if (!active) return
    let live = true
    myPersonas(slug).then(
      (found) => live && setPersonas(found),
      // Without them, the user writes as themselves.
      () => live && setPersonas([]),
    )
    return () => {
      live = false
    }
  }, [slug, active])

  const identities = useMemo(() => {
    const me: Identity['actor'] = {
      id: 'me',
      type: 'person',
      username: profile.username,
      handle: profile.handle,
      displayName: profile.displayName || null,
      avatar: profile.avatarUrl
        ? { id: 'me', url: profile.avatarUrl, smallUrl: profile.avatarUrl, width: 0, height: 0, blurhash: null, altText: null }
        : null,
      persona: null,
    }
    return group && active ? identitiesOf(me, personas, group) : [{ kind: 'me' as const, key: 'me', actor: me }]
  }, [profile, group, active, personas])

  const chosen = (key && identities.find((identity) => identity.key === key)) || rememberedIdentity(slug, identities)
  const choose = useCallback(
    (next: string) => {
      setKey(next)
      rememberIdentity(slug, next)
    },
    [slug],
  )
  return { identities, chosen, choose }
}

/**
 * The group page's identities, for the comment forms under its posts
 * (IdentityProvider): the same choice as the post box's, remembered per group.
 */
export type CommentIdentities = { wallId: string } & GroupIdentities

export const IdentityContext = createContext<CommentIdentities | null>(null)

/** Whom to comment as on a post on `wallId`; null outside its group's page, or with no choice. */
export function useCommentIdentities(wallId: string): GroupIdentities | null {
  const value = useContext(IdentityContext)
  return value && value.wallId === wallId && value.identities.length > 1 ? value : null
}

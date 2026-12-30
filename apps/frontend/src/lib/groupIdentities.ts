import { createContext, useCallback, useContext, useMemo, useState } from 'react'
import { useMyProfile } from './myProfile'
import {
  identitiesOf,
  type Identity,
  type Persona,
  rememberedIdentity,
  rememberedKey,
  rememberIdentity,
  useMyPersonas,
} from './personas'
import type { GroupView } from './views'

/** Whom the user may write as in one group, and whom they chose. */
export type GroupIdentities = {
  identities: Identity[]
  chosen: Identity
  choose: (key: string) => void
}

/**
 * The same, as the group's page loads it. `waiting`: the identity
 * remembered for the group isn't known yet (its personas are loading), or
 * couldn't be read (`failed`; `retry` asks again): nothing is written until
 * it is, lest it go out in the user's own name.
 */
export type LoadedGroupIdentities = GroupIdentities & {
  waiting: boolean
  failed: boolean
  retry: () => void
}

const NONE: Persona[] = []

/**
 * The user, their personas there and, for a moderator, the group: for an
 * active member of `group` (none loaded yet: the user alone). The choice is
 * remembered per group, on this device.
 */
export function useGroupIdentities(slug: string, group: GroupView | null): LoadedGroupIdentities {
  const { profile } = useMyProfile()
  const [key, setKey] = useState<string | null>(null)
  const active = group?.membership?.status === 'active'

  const { loaded, restart } = useMyPersonas(active ? slug : null)
  const personas = loaded.status === 'ready' ? loaded.data : NONE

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
  // Remembered, and not among those known without the personas (the user, the group).
  const remembered = key ?? rememberedKey(slug)
  const unknown = !!remembered && !identities.some((identity) => identity.key === remembered)
  return {
    identities,
    chosen,
    choose,
    waiting: active && loaded.status !== 'ready' && unknown,
    failed: loaded.status === 'failed',
    retry: restart,
  }
}

/**
 * The group page's identities, for the comment forms under its posts
 * (IdentityProvider): the same choice as the post box's, remembered per group.
 */
export type CommentIdentities = { wallId: string; /** Not known yet: no comment is taken. */ waiting?: boolean } & GroupIdentities

export const IdentityContext = createContext<CommentIdentities | null>(null)

/** Whom to comment as on a post on `wallId`; null outside its group's page, or with no choice. */
export function useCommentIdentities(wallId: string): GroupIdentities | null {
  const value = useContext(IdentityContext)
  return value && value.wallId === wallId && value.identities.length > 1 ? value : null
}

/** Whether comments on a post on `wallId` must wait: whom the user writes as there isn't known yet. */
export function useCommentsWaiting(wallId: string): boolean {
  const value = useContext(IdentityContext)
  return value?.wallId === wallId && value.waiting === true
}

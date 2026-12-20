import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { useMyProfile } from './myProfile'
import {
  identitiesOf,
  type Identity,
  myPersonas,
  type Persona,
  rememberedIdentity,
  rememberedKey,
  rememberIdentity,
} from './personas'
import { type GroupView, serverOf } from './views'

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

/**
 * The user, their personas there and, for a moderator, the group: for an
 * active member of `group` (none loaded yet: the user alone). The choice is
 * remembered per group, on this device.
 */
export function useGroupIdentities(slug: string, group: GroupView | null): LoadedGroupIdentities {
  const { profile } = useMyProfile()
  const [attempt, setAttempt] = useState(0)
  const request = `${slug}#${attempt}`
  const [loaded, setLoaded] = useState<{ request: string; personas: Persona[] | null } | null>(null)
  const [key, setKey] = useState<string | null>(null)
  // In a group of another server, people here write as themselves alone (for now).
  const elsewhere = !!group && serverOf(group.handle) !== serverOf(profile.handle)
  const active = group?.membership?.status === 'active' && !elsewhere

  useEffect(() => {
    if (!active) return
    let live = true
    myPersonas(slug).then(
      (personas) => live && setLoaded({ request, personas }),
      () => live && setLoaded({ request, personas: null }),
    )
    return () => {
      live = false
    }
  }, [slug, active, request])

  const answer = loaded?.request === request ? loaded : null
  const personas = useMemo(() => answer?.personas ?? [], [answer])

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
  const unread = !!active && !answer?.personas
  return {
    identities,
    chosen,
    choose,
    waiting: unread && unknown,
    failed: answer !== null && answer.personas === null,
    retry: () => setAttempt((n) => n + 1),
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

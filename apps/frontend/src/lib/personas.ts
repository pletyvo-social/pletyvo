import { api } from './api'
import type { Accent } from './myProfile'
import { useRead } from './query/useRead'
import type { ActorSummary, GroupView, WrittenBy } from './views'

/*
 * Personas (group profiles): someone's profile in one group, to write there
 * as. The backend's `src/personas` (persona.views.ts, `Persona`).
 */

/** Same as the backend's limits (persona-options.ts). */
export const PERSONA_LIMITS = { perGroup: 3, name: 50, bio: 500 } as const

export type OwnerVisibleTo = 'members' | 'moderators'

/** `Persona`: a persona's card, as the viewer sees it. */
export type Persona = {
  actor: ActorSummary
  bio: string | null
  accent: Accent
  group: { slug: string; handle: string; name: string }
  createdAt: string
  deleted: boolean
  /** Who plays it, when the viewer may know. */
  writtenBy: WrittenBy | null
  /** The owner's choice; null for anyone else. */
  ownerVisibleTo: OwnerVisibleTo | null
  permissions: { edit: boolean }
}

/** What a new persona takes, or a change of one. */
export type PersonaDraft = {
  name: string
  bio: string | null
  avatarMediaId: string | null
  accent: Accent
  ownerVisibleTo: OwnerVisibleTo
}

/** The name its routes and page take: its full address, in a group of another server. */
export function personaName({ actor, group }: Pick<Persona, 'actor' | 'group'>): string {
  return (group.slug.includes('@') ? actor.handle : actor.username) ?? ''
}

/** The user's live personas in the group `slug`; null reads nothing. 403 `NOT_A_MEMBER` for anyone who isn't in it. */
export const useMyPersonas = (slug: string | null) =>
  useRead(slug === null ? null : ['my personas', slug], async () => {
    const { items } = await api<{ items: Persona[] }>(`/groups/${encodeURIComponent(slug!)}/personas/mine`)
    return items
  })

/** 403 `PERSONAS_OFF` when the group turned them off, 409 `PERSONA_LIMIT` past three. */
export function createPersona(slug: string, draft: PersonaDraft): Promise<Persona> {
  return api<Persona>(`/groups/${encodeURIComponent(slug)}/personas`, { method: 'POST', body: draft })
}

export function updatePersona(name: string, change: Partial<PersonaDraft>): Promise<Persona> {
  return api<Persona>(`/personas/${encodeURIComponent(name)}`, { method: 'PATCH', body: change })
}

/**
 * Deletes it for good: nobody writes as it again. What it wrote stays
 * under its name, or, `withPosts`, goes too, with its name and avatar.
 */
export function deletePersona(name: string, withPosts = false): Promise<void> {
  return api<void>(`/personas/${encodeURIComponent(name)}${withPosts ? '?withPosts=true' : ''}`, { method: 'DELETE' })
}

export function getPersona(name: string): Promise<Persona> {
  return api<Persona>(`/personas/${encodeURIComponent(name)}`)
}

/** Whom the user may write as in a group: themselves, a persona of theirs, or the group. */
export type Identity = {
  kind: 'me' | 'persona' | 'group'
  /** `me`, else the actor id that goes as `as`. */
  key: string
  actor: Pick<ActorSummary, 'id' | 'type' | 'username' | 'handle' | 'displayName' | 'avatar' | 'persona'>
  /** For a persona: who learns it's the user. */
  ownerVisibleTo?: OwnerVisibleTo | null
  /** For the group: only its moderators write as it (it doesn't let members). */
  moderatorsOnly?: boolean
}

/**
 * The user, their personas (in the order made), then the group, for its
 * moderators, and for its members when it lets them write as it.
 */
export function identitiesOf(me: Identity['actor'], personas: Persona[], group: GroupView): Identity[] {
  return [
    { kind: 'me', key: 'me', actor: me },
    ...personas.map(
      (persona): Identity => ({
        kind: 'persona',
        key: persona.actor.id,
        actor: persona.actor,
        ownerVisibleTo: persona.ownerVisibleTo,
      }),
    ),
    ...(group.permissions.writeAsGroup
      ? [
          {
            kind: 'group' as const,
            key: group.id,
            moderatorsOnly: !group.membersWriteAsGroup,
            actor: {
              id: group.id,
              type: 'group' as const,
              username: group.slug,
              handle: group.handle,
              displayName: group.name,
              avatar: group.appearance.avatar,
              persona: null,
            },
          },
        ]
      : []),
  ]
}

/** `as` for an identity: none for the user themselves. */
export function asOf(identity: Identity): string | undefined {
  return identity.kind === 'me' ? undefined : identity.key
}

const storageKey = (slug: string) => `pletyvo.postAs.${slug}`

/** The key of the identity last written as in this group, on this device; null for none. */
export function rememberedKey(slug: string): string | null {
  try {
    return localStorage.getItem(storageKey(slug))
  } catch {
    // Storage may be off; the user it is.
    return null
  }
}

/** The identity last written as in this group, on this device; the user when it's gone. */
export function rememberedIdentity(slug: string, identities: Identity[]): Identity {
  const key = rememberedKey(slug)
  return identities.find((identity) => identity.key === key) ?? identities[0]
}

export function rememberIdentity(slug: string, key: string): void {
  try {
    localStorage.setItem(storageKey(slug), key)
  } catch {
    // Not remembered, then.
  }
}

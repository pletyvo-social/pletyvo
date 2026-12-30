import type { ActorSummary } from '@pletyvo/types'
import i18n from 'i18next'
import { ACCENT_TOKEN } from './myProfile'

/*
 * How people, groups and personas are shown: what they are called, how their
 * avatars look and where their pages are.
 */

/** Letter avatar backgrounds are theme tokens, so they follow the palette. */
export type AvatarColor = 'header' | 'active' | 'neutral' | 'badge' | 'header-control'

/**
 * The name to show: the display name, else the username. A person of
 * another server goes by their address (`@olena@b.example`) where a username
 * would be, and is named by its name part (`olena`), as one here is.
 */
export function actorName(actor: Pick<ActorSummary, 'displayName' | 'username' | 'handle' | 'banned'>): string {
  // Banned: the name goes with the avatar; the handle still says which account it is.
  if (actor.banned) return i18n.t('profile.bannedName')
  const username = actor.username || actor.handle || ''
  return actor.displayName?.trim() || (/^@(.+)@[^@]+$/.exec(username)?.[1] ?? username) || '?'
}

/**
 * A name as one segment of a path: an address of another server stays
 * readable (`@`, and `:` of a port), while what its server allows in a name
 * (`?`, `#`, `%`, `/`) can't end the path or lead to another page.
 */
const segment = (name: string) => encodeURIComponent(name).replace(/%40|%3A/g, decodeURIComponent)

/** A person's page: `/u/:username`, or `/u/@name@server` for a person of another server. */
export function personPath(username: string): string {
  return `/u/${segment(username)}`
}

/** A group's page: `/g/:slug`, or `/g/@name@server` for a group of another server. */
export function groupPath(slug: string): string {
  return `/g/${segment(slug)}`
}

/** Where an actor's page is: a group's, a persona's, the user's own (`/me`), or another person's. */
export function actorPath(actor: Pick<ActorSummary, 'type' | 'username' | 'handle'>, myHandle: string): string {
  // One of another server opens here too, by their full address.
  const elsewhere = !!actor.handle && serverOf(actor.handle) !== serverOf(myHandle)
  const name = (elsewhere ? actor.handle : actor.username) ?? ''
  if (actor.type === 'persona') return `/persona/${segment(name)}`
  if (actor.type === 'group') return groupPath(name)
  if (elsewhere) return personPath(name)
  return actor.handle === myHandle ? '/me' : personPath(name)
}

// Not `header`: an avatar in the header would vanish into it.
const AVATAR_COLORS: AvatarColor[] = ['active', 'neutral', 'badge', 'header-control']

/**
 * A persona deleted with what it wrote: no name is left, so it shows as
 * "Deleted profile", with no picture or link. One deleted without keeps its
 * name with what it wrote.
 */
export function isDeletedPersona(actor: Pick<ActorSummary, 'persona' | 'displayName'>): boolean {
  return actor.persona?.deleted === true && !actor.displayName
}

/** The name a post, a comment or an avatar's letter goes by: "Deleted profile" for such a persona, else `actorName()`. */
export function signedName(actor: Pick<ActorSummary, 'persona' | 'displayName' | 'username' | 'handle' | 'banned'>): string {
  return isDeletedPersona(actor) ? i18n.t('persona.deleted') : actorName(actor)
}

/** How an actor's avatar looks: a group's is square, a persona's ringed, in its own colour; a banned person's is the banned picture. */
export function avatarOf(actor: Pick<ActorSummary, 'id' | 'type' | 'handle' | 'avatar' | 'persona' | 'banned'>) {
  return {
    /** Draw the banned picture (`<Avatar banned>`). */
    banned: actor.banned === true,
    color: actor.persona ? ACCENT_TOKEN[actor.persona.accent] : avatarColorOf(actor.handle ?? actor.id),
    src: actor.avatar?.smallUrl,
    shape: actor.type === 'group' ? ('square' as const) : ('round' as const),
    dashed: actor.type === 'persona',
  }
}

/** A letter avatar's colour: the same for the same handle everywhere. */
export function avatarColorOf(key: string): AvatarColor {
  let hash = 0
  for (const char of key) hash = (hash * 31 + char.charCodeAt(0)) | 0
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length]
}

/** The server part of a handle: `pletyvo.social` of `@olena@pletyvo.social`. */
export function serverOf(handle: string | null | undefined) {
  return handle?.split('@').at(-1)
}

/** The server of `actor`, when `other` is on another one: by the addresses devices check, not by names. */
export function otherServerOf(actor: string, other: string): string | null {
  const { host } = new URL(actor)
  return host === new URL(other).host ? null : host
}

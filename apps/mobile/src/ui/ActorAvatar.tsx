import { initialOf, nameOf, useMyProfile } from '@pletyvo/core/myProfile'
import { avatarColorOf, avatarOf, signedName } from '@pletyvo/core/views'
import type { ActorSummary } from '@pletyvo/types'
import { Avatar } from './Avatar'

type Pictured = Pick<ActorSummary, 'id' | 'type' | 'username' | 'handle' | 'displayName' | 'avatar' | 'persona' | 'banned'>

/** The avatar of a person, a group or a persona, the same everywhere: see `avatarOf`. */
export function ActorAvatar({ actor, size }: { actor: Pictured; size?: number }) {
  return <Avatar initial={initialOf(signedName(actor))} {...avatarOf(actor)} size={size} />
}

/** That of whoever is signed in here. */
export function OwnAvatar({ size }: { size: number }) {
  const { profile } = useMyProfile()
  return <Avatar initial={initialOf(nameOf(profile))} color={avatarColorOf(profile.handle)} src={profile.avatarUrl} size={size} />
}

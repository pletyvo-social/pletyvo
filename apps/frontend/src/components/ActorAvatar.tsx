import { initialOf } from '@pletyvo/core/myProfile'
import { avatarOf, signedName } from '@pletyvo/core/views'
import type { ActorSummary } from '@pletyvo/types'
import { Avatar } from './Avatar'

type Props = {
  /** Whom it shows: a person, a group or a persona, as the server sent them. */
  actor: Pick<ActorSummary, 'id' | 'type' | 'username' | 'handle' | 'displayName' | 'avatar' | 'persona' | 'banned'>
  /** px, as `Avatar`'s. */
  size?: number
  className?: string
}

/**
 * An actor's avatar, drawn the same everywhere: their small picture or the
 * letter of their name, square for a group, a persona's in its accent with a
 * dashed ring, and the banned picture for someone banned here.
 */
export function ActorAvatar({ actor, size, className }: Props) {
  return <Avatar initial={initialOf(signedName(actor))} {...avatarOf(actor)} size={size} className={className} />
}

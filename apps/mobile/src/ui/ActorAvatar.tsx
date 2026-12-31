import { initialOf } from '@pletyvo/core/myProfile'
import { avatarOf, signedName } from '@pletyvo/core/views'
import type { ActorSummary } from '@pletyvo/types'
import { Avatar } from './Avatar'

/** The avatar of a person, a group or a persona, the same everywhere: see `avatarOf`. */
export function ActorAvatar({ actor, size }: { actor: ActorSummary; size?: number }) {
  return <Avatar initial={initialOf(signedName(actor))} {...avatarOf(actor)} size={size} />
}

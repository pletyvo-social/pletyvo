import { useTranslation } from 'react-i18next'
import { initialOf } from '../lib/myProfile'
import { actorName, avatarOf, isDeletedPersona, type ActorSummary } from '../lib/views'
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
  const { t } = useTranslation()
  const look = avatarOf(actor)
  const name = isDeletedPersona(actor) ? t('persona.deleted') : actorName(actor)
  return <Avatar initial={initialOf(name)} {...look} size={size} className={className} />
}

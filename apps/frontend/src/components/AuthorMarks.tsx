import { actorName, isDeletedPersona, signedName } from '@pletyvo/core/views'
import type { ActorSummary, WrittenBy } from '@pletyvo/types'
import { useTranslation } from 'react-i18next'
import { ActorLink } from './ActorLink'
import { Icon } from './Icon'
import styles from './AuthorMarks.module.css'

/** The name a post or comment is signed with: a link, or "Deleted profile". */
export function AuthorName({ actor, className }: { actor: ActorSummary; className?: string }) {
  if (isDeletedPersona(actor)) return <span className={`${className ?? ''} ${styles.deleted}`}>{signedName(actor)}</span>
  return (
    <ActorLink actor={actor} className={className}>
      {actorName(actor)}
    </ActorLink>
  )
}

/** "group profile" by a persona's name, "posted as the group" by the group's. */
export function AuthorChip({ actor }: { actor: ActorSummary }) {
  const { t } = useTranslation()
  if (actor.type === 'persona') return <span className={styles.chip}>{t('post.chipPersona')}</span>
  if (actor.type === 'group') return <span className={styles.chip}>{t('post.chipGroup')}</span>
  return null
}

/** "written by Serhii", for a persona whose group's members may know who plays it. */
export function PlayedBy({ writtenBy }: { writtenBy: WrittenBy | null }) {
  const { t } = useTranslation()
  if (writtenBy?.visibleTo !== 'members') return null
  return (
    <>
      {t('post.writtenBy')}{' '}
      <ActorLink actor={writtenBy.actor} className={styles.who}>
        {actorName(writtenBy.actor)}
      </ActorLink>
      {' · '}
    </>
  )
}

/**
 * Who wrote it, for the viewer alone and a few others: the group's
 * moderators. "Author: X" for what the group wrote, "written by X" for a persona.
 */
export function ModeratorsLine({ author, writtenBy }: { author: ActorSummary; writtenBy: WrittenBy | null }) {
  const { t } = useTranslation()
  if (writtenBy?.visibleTo !== 'moderators') return null
  return (
    <p className={styles.modsLine}>
      <Icon name="lock" size={12} />
      <span>
        {author.type === 'group' ? t('post.author') : t('post.writtenBy')}{' '}
        <ActorLink actor={writtenBy.actor} className={styles.who}>
          {actorName(writtenBy.actor)}
        </ActorLink>
        {' · '}
        {t('post.modsOnly')}
      </span>
    </p>
  )
}

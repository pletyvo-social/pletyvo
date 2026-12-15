import { useTranslation } from 'react-i18next'
import { type ActorSummary, type WrittenBy, actorName, isDeletedPersona } from '../lib/views'
import { ActorLink } from './ActorLink'
import { Icon } from './Icon'
import styles from './AuthorMarks.module.css'

/** The name a post or comment is signed with: a link, or "Deleted profile". */
export function AuthorName({ actor, className }: { actor: ActorSummary; className?: string }) {
  const { t } = useTranslation()
  if (isDeletedPersona(actor)) return <span className={`${className ?? ''} ${styles.deleted}`}>{t('persona.deleted')}</span>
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

/** "played by Serhii", for a persona whose group's members may know who plays it. */
export function PlayedBy({ writtenBy }: { writtenBy: WrittenBy | null }) {
  const { t } = useTranslation()
  if (writtenBy?.visibleTo !== 'members') return null
  return (
    <>
      {t('post.playedBy')}{' '}
      <ActorLink actor={writtenBy.actor} className={styles.who}>
        {actorName(writtenBy.actor)}
      </ActorLink>
      {' · '}
    </>
  )
}

/**
 * Who wrote it, for the viewer alone and a few others: the group's
 * moderators. "Author: X" for what the group wrote, "played by X" for a persona.
 */
export function ModeratorsLine({ author, writtenBy }: { author: ActorSummary; writtenBy: WrittenBy | null }) {
  const { t } = useTranslation()
  if (writtenBy?.visibleTo !== 'moderators') return null
  return (
    <p className={styles.modsLine}>
      <Icon name="lock" size={12} />
      <span>
        {author.type === 'group' ? t('post.author') : t('post.playedBy')}{' '}
        <ActorLink actor={writtenBy.actor} className={styles.who}>
          {actorName(writtenBy.actor)}
        </ActorLink>
        {' · '}
        {t('post.modsOnly')}
      </span>
    </p>
  )
}

import { actorName } from '@pletyvo/core/views'
import type { ActorSummary } from '@pletyvo/types'
import { useTranslation } from 'react-i18next'
import { ActorAvatar } from '../../components/ActorAvatar'
import { Button } from '../../components/Button'
import { ChatDialog } from './ChatDialog'
import styles from './Messages.module.css'

/** `actor`: null while whom the reaction names is not known here. */
export type Reactor = { actor: ActorSummary | null; emoji: string; mine: boolean }

/** Who reacted to a message of a group, each with their emoji, the first first. */
export function WhoReactedDialog({ open, reactors, onClose }: { open: boolean; reactors: Reactor[]; onClose: () => void }) {
  const { t } = useTranslation()
  return (
    // None left to show: the last one was taken back while it was open.
    <ChatDialog open={open && reactors.length > 0} title={t('reactions.who')} onClose={onClose}>
      <ul className={styles.groupPeople}>
        {reactors.map(({ actor, emoji, mine }, i) => {
          const name = actor ? actorName(actor) : '?'
          return (
            <li key={actor?.id ?? i} className={styles.groupPerson}>
              {actor && <ActorAvatar actor={actor} size={36} />}
              <span className={styles.personText}>
                <b>{mine ? `${name} (${t('groupChats.people.you')})` : name}</b>
                {actor && <span>{actor.handle}</span>}
              </span>
              <span className={styles.reactorEmoji}>{emoji}</span>
            </li>
          )
        })}
      </ul>
      <div className={`${styles.dialogButtons} ${styles.dialogEnd}`}>
        <Button onClick={onClose}>{t('groupChats.people.close')}</Button>
      </div>
    </ChatDialog>
  )
}

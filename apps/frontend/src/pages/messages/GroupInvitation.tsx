import { KeysChangedError } from '@pletyvo/core/e2ee/device'
import { MembershipChangedError } from '@pletyvo/core/e2ee/groupDevice'
import { block } from '@pletyvo/core/messages/api'
import { messagingErrorText } from '@pletyvo/core/messages/errors'
import type { GroupThread, GroupThreadState } from '@pletyvo/core/messages/groupThread'
import { actorName, otherServerOf } from '@pletyvo/core/views'
import type { GroupChat } from '@pletyvo/types'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ActorLink } from '../../components/ActorLink'
import { Button } from '../../components/Button'
import { ChangedKeys } from './ChangedKeys'
import { GroupAvatar } from './GroupAvatar'
import { shownProfile } from './groupText'
import styles from './Messages.module.css'

/** A group the person is invited to: what it is, who invites them, and their answer. */
export function GroupInvitation({
  thread,
  chat,
  profile,
  onGone,
  onBlocked,
  onChanged,
}: {
  thread: GroupThread
  chat: GroupChat
  profile: GroupThreadState['profile']
  /** The invitation is off this person's list. */
  onGone: () => void
  /** Who invites is blocked: the invitation shows no more, and no event tells of it. */
  onBlocked: () => void
  /** The person is in the group already: this makes way for it, which says why they weren't taken out. */
  onChanged: (error: MembershipChangedError) => void
}) {
  const { t } = useTranslation()
  const [busy, setBusy] = useState<'join' | 'decline' | 'block' | null>(null)
  const [error, setError] = useState<unknown>(null)

  const answer = (what: 'join' | 'decline' | 'block', work: () => Promise<void>) => {
    setBusy(what)
    setError(null)
    work().catch((failure: unknown) => {
      if (failure instanceof MembershipChangedError) onChanged(failure)
      else setError(failure)
      setBusy(null)
    })
  }

  const owner = actorName(chat.owner)
  const { handle } = chat.owner
  const stranger = !chat.invite?.fromFriend
  const server = otherServerOf(chat.owner.url, thread.device.device.actor)
  const join = () => answer('join', () => thread.join())

  return (
    <div className={styles.invitation}>
      <GroupAvatar id={chat.id} profile={shownProfile(chat, profile)} size={96} />
      <h2 className={styles.invitationName}>{profile?.name ?? t('groupChats.unnamed')}</h2>
      <p className={styles.invitationFrom}>
        {t('groupChats.invitation.from', { name: owner })}
        <br />
        <ActorLink actor={chat.owner}>{chat.owner.handle}</ActorLink> · {t('groupChats.members', { count: chat.memberCount })}
      </p>
      {stranger && <p className={styles.dialogText}>{t('groupChats.invitation.stranger', { name: owner })}</p>}
      <p className={styles.dialogText}>{t('groupChats.invitation.about')}</p>
      {server && <p className={styles.dialogText}>{t('groupChats.invitation.keptOn', { server })}</p>}
      {error instanceof KeysChangedError ? (
        <ChangedKeys
          device={thread.device.device}
          record={error.record}
          name={owner}
          onAccept={() => answer('join', () => thread.acceptChangedKeys([error.record]).then(() => thread.join()))}
        />
      ) : (
        error !== null && (
          <p className={styles.error} role="alert">
            {messagingErrorText(error)}
          </p>
        )
      )}
      <div className={styles.invitationButtons}>
        <Button disabled={busy !== null} onClick={join}>
          {t(busy === 'join' ? 'groupChats.invitation.joining' : 'groupChats.invitation.join')}
        </Button>
        <Button variant="secondary" disabled={busy !== null} onClick={() => answer('decline', () => thread.leave().then(onGone))}>
          {t('groupChats.invitation.decline')}
        </Button>
        {stranger && handle && (
          <Button variant="secondary" disabled={busy !== null} onClick={() => answer('block', () => block(handle).then(onBlocked))}>
            {t('groupChats.invitation.block', { name: owner })}
          </Button>
        )}
      </div>
    </div>
  )
}

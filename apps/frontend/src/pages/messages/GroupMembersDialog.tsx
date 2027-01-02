import type { Device } from '@pletyvo/core/e2ee/device'
import { messagingErrorText } from '@pletyvo/core/messages/errors'
import type { GroupThreadState } from '@pletyvo/core/messages/groupThread'
import { useMyProfile } from '@pletyvo/core/myProfile'
import { actorName, actorPath } from '@pletyvo/core/views'
import type { GroupMember } from '@pletyvo/types'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'
import { ActorAvatar } from '../../components/ActorAvatar'
import { Button } from '../../components/Button'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { Icon } from '../../components/Icon'
import { Menu, type MenuItem } from '../../components/Menu'
import { ChatDialog } from './ChatDialog'
import styles from './Messages.module.css'
import { SafetyCodeDialog } from './SafetyCodeDialog'

type Props = {
  device: Device
  state: Pick<GroupThreadState, 'members' | 'changed' | 'forged'>
  owner: boolean
  onRemove: (member: GroupMember) => Promise<void>
  onInvite: () => void
  onClose: () => void
}

/** Who is in a group or invited: their pages and safety codes, and for the owner, taking them out. */
export function GroupMembersDialog({ open, ...rest }: Props & { open: boolean }) {
  const { t } = useTranslation()
  return (
    <ChatDialog open={open} title={t('groupChats.people.title')} onClose={rest.onClose}>
      <People {...rest} />
    </ChatDialog>
  )
}

function People({ device, state, owner, onRemove, onInvite, onClose }: Props) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { profile } = useMyProfile()
  const [comparing, setComparing] = useState<GroupMember | null>(null)
  const [removing, setRemoving] = useState<GroupMember | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)

  const remove = (member: GroupMember) => {
    setRemoving(null)
    setBusy(true)
    setError(null)
    onRemove(member)
      .catch(setError)
      .finally(() => setBusy(false))
  }

  const actions = (member: GroupMember): MenuItem[] => [
    { id: 'profile', label: t('groupChats.people.profile'), icon: 'me', onSelect: () => void navigate(actorPath(member.actor, profile.handle)) },
    ...(member.state === 'member'
      ? [{ id: 'safety', label: t('groupChats.people.safetyCode'), icon: 'shield' as const, onSelect: () => setComparing(member) }]
      : []),
    ...(!owner
      ? []
      : member.state === 'member'
        ? [{ id: 'remove', label: t('groupChats.people.remove'), icon: 'userMinus' as const, onSelect: () => setRemoving(member) }]
        : [{ id: 'takeBack', label: t('groupChats.people.takeBack'), icon: 'userMinus' as const, onSelect: () => remove(member) }]),
  ]

  return (
    <>
      {owner && (
        <Button variant="secondary" size="sm" className={styles.groupInviteButton} onClick={onInvite}>
          <Icon name="userPlus" size={18} /> {t('groupChats.invite.title')}
        </Button>
      )}
      {error !== null && (
        <p className={styles.error} role="alert">
          {messagingErrorText(error)}
        </p>
      )}
      <ul className={styles.groupPeople}>
        {state.members.map((member, i) => {
          const { actor } = member
          const name = actorName(actor)
          const me = actor.url === device.actor
          const about = state.forged.some((one) => one.url === actor.url)
            ? t('groupChats.people.forged')
            : member.state === 'invited'
              ? t('groupChats.people.invited')
              : // The owner comes first (`GroupChatDetails`).
                i === 0
                ? t('groupChats.people.owner')
                : null
          return (
            <li key={actor.id} className={styles.groupPerson}>
              <ActorAvatar actor={actor} size={36} />
              <span className={styles.personText}>
                <b>{me ? `${name} (${t('groupChats.people.you')})` : name}</b>
                <span>{actor.handle}</span>
                {about && <span>{about}</span>}
              </span>
              {!me && (
                <Menu
                  label={t('groupChats.people.actions', { name })}
                  buttonClassName={styles.iconButton}
                  trigger={<Icon name="more" />}
                  disabled={busy}
                  items={actions(member)}
                />
              )}
            </li>
          )
        })}
      </ul>
      <div className={`${styles.dialogButtons} ${styles.dialogEnd}`}>
        <Button onClick={onClose}>{t('groupChats.people.close')}</Button>
      </div>
      <SafetyCodeDialog
        open={comparing !== null}
        device={device}
        record={
          comparing &&
          (state.changed.find((record) => record.actor === comparing.actor.url && record.keyVersion === comparing.keyVersion) ??
            device.acceptedRecordOf(comparing.actor.url) ?? null)
        }
        name={comparing ? actorName(comparing.actor) : ''}
        onClose={() => setComparing(null)}
      />
      <ConfirmDialog
        open={removing !== null}
        title={t('groupChats.people.removeTitle', { name: removing ? actorName(removing.actor) : '' })}
        confirmLabel={t('groupChats.people.removeConfirm')}
        onCancel={() => setRemoving(null)}
        onConfirm={() => removing && remove(removing)}
      >
        <p>{t('groupChats.people.removeBody')}</p>
      </ConfirmDialog>
    </>
  )
}

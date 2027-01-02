import { ApiError } from '@pletyvo/api-client/api'
import { type Device, KeysChangedError } from '@pletyvo/core/e2ee/device'
import { isNotFederated, messagingErrorText } from '@pletyvo/core/messages/errors'
import { useInvitees } from '@pletyvo/core/messages/invitees'
import { useMyProfile } from '@pletyvo/core/myProfile'
import { addressErrorText, addressOf, mayFindLater } from '@pletyvo/core/search'
import { actorName, serverOf } from '@pletyvo/core/views'
import type { ActorSummary, GroupMember } from '@pletyvo/types'
import type { TFunction } from 'i18next'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { ActorAvatar } from '../../components/ActorAvatar'
import { Button } from '../../components/Button'
import { Icon } from '../../components/Icon'
import { TextField } from '../../components/TextField'
import { ChangedKeys } from './ChangedKeys'
import { ChatDialog } from './ChatDialog'
import styles from './Messages.module.css'

type Props = {
  device: Device
  members: GroupMember[]
  onInvite: (who: ActorSummary) => Promise<void>
  onClose: () => void
}

/**
 * People who are not in the group yet, to invite one by one: friends to begin
 * with, anyone of this server by name, and of another one by address.
 */
export function GroupInviteDialog({ open, ...rest }: Props & { open: boolean }) {
  const { t } = useTranslation()
  return (
    <ChatDialog open={open} title={t('groupChats.invite.title')} onClose={rest.onClose}>
      <People {...rest} />
    </ChatDialog>
  )
}

function People({ device, members, onInvite, onClose }: Props) {
  const { t } = useTranslation()
  const { profile } = useMyProfile()
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [invited, setInvited] = useState<ReadonlySet<string>>(new Set())
  const [failure, setFailure] = useState<{ who: ActorSummary; error: unknown } | null>(null)
  // Those in the group when this opened; whom the person invites here stays, marked.
  const [inIt] = useState(() => new Set(members.map((member) => member.actor.url)))
  const here = serverOf(profile.handle)
  const address = addressOf(typed)
  // Someone of another server: that one is asked.
  const elsewhere = address && address.host !== here ? address : null
  const query = elsewhere ? `@${elsewhere.name}@${elsewhere.host}` : address ? address.name : typed.trim().replace(/^@/, '')
  const { found, error: failed, retry } = useInvitees(query, inIt)
  // While a name is typed those found before stay; at an address there is one person or none.
  const people = elsewhere && found?.asked !== query ? null : (found?.people.filter((actor) => !inIt.has(actor.url)) ?? null)
  const alreadyIn = elsewhere && people?.length === 0

  /** `first`: what has to happen before. */
  const invite = (who: ActorSummary, first?: () => Promise<void>) => {
    setBusy(who.url)
    setFailure(null)
    Promise.resolve(first?.())
      .then(() => onInvite(who))
      .then(() => setInvited((now) => new Set(now).add(who.url)))
      .catch((error: unknown) => setFailure({ who, error }))
      .finally(() => setBusy(null))
  }

  const acceptAndInvite = (who: ActorSummary, { record }: KeysChangedError) => invite(who, () => device.trust(who.handle!, record))

  return (
    <>
      <p className={styles.dialogText}>{t('groupChats.invite.about')}</p>
      <TextField
        label={t('groupChats.invite.search')}
        hint={t('groupChats.invite.hint')}
        type="search"
        data-focus-first=""
        value={typed}
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        maxLength={200}
        onChange={(e) => {
          setTyped(e.target.value)
          setFailure(null)
        }}
      />
      {failure && failure.error instanceof KeysChangedError && failure.who.handle ? (
        <ChangedKeys
          device={device}
          record={failure.error.record}
          name={actorName(failure.who)}
          disabled={busy !== null}
          onAccept={() => acceptAndInvite(failure.who, failure.error as KeysChangedError)}
        />
      ) : (
        failure && (
          <p className={styles.error} role="alert">
            {t('groupChats.invite.failed', { name: actorName(failure.who), reason: reasonOf(failure.error, t, serverOf(failure.who.handle) !== here) })}
            {isNotFederated(failure.error) && (
              <>
                {' '}
                <Link to="/me/edit">{t('messages.errors.privacyLink')}</Link>
              </>
            )}
          </p>
        )
      )}
      {failed !== null ? (
        <div className={styles.groupLookup} role="alert">
          <p className={styles.error}>{elsewhere ? addressErrorText(failed, elsewhere) : messagingErrorText(failed)}</p>
          {mayFindLater(failed) && (
            <Button variant="secondary" size="sm" onClick={retry}>
              {t('app.retry')}
            </Button>
          )}
        </div>
      ) : (
        elsewhere &&
        people === null && (
          <p className={styles.dialogText} role="status">
            {t('search.address.looking', { server: elsewhere.host })}
          </p>
        )
      )}
      {alreadyIn && <p className={styles.dialogText}>{t('groupChats.errors.memberExists')}</p>}
      {query && !elsewhere && failed === null && people?.length === 0 && <p className={styles.dialogText}>{t('groupChats.invite.noneFound')}</p>}
      {people && people.length > 0 && (
        <ul className={styles.groupPeople} aria-label={t(query ? 'groupChats.invite.found' : 'messages.new.friends')}>
          {people.map((who) => {
            const name = actorName(who)
            return (
              <li key={who.id} className={styles.groupPerson}>
                <ActorAvatar actor={who} size={36} />
                <span className={styles.personText}>
                  <b>{name}</b>
                  <span>{who.handle}</span>
                </span>
                {invited.has(who.url) ? (
                  <span className={styles.groupPersonState} role="status">
                    <Icon name="check" size={16} /> {t('groupChats.invite.invited')}
                  </span>
                ) : (
                  <Button size="sm" variant="secondary" aria-label={t('groupChats.invite.inviteName', { name })} disabled={busy !== null} onClick={() => invite(who)}>
                    {t(busy === who.url ? 'groupChats.invite.inviting' : 'groupChats.invite.invite')}
                  </Button>
                )}
              </li>
            )
          })}
        </ul>
      )}
      <div className={`${styles.dialogButtons} ${styles.dialogEnd}`}>
        <Button onClick={onClose}>{t('groupChats.invite.done')}</Button>
      </div>
    </>
  )
}

/** Why someone wasn't invited, said of them and not of the group. `remote`: they are on another server. */
function reasonOf(error: unknown, t: TFunction, remote: boolean): string {
  if (error instanceof ApiError && error.code === 'GROUP_CHAT_UNAVAILABLE') return t('groupChats.invite.unavailable')
  if (isNotFederated(error)) return t('groupChats.invite.notFederated')
  return messagingErrorText(error, { remote })
}

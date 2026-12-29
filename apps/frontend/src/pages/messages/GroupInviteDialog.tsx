import type { TFunction } from 'i18next'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ActorAvatar } from '../../components/ActorAvatar'
import { Button } from '../../components/Button'
import { Icon } from '../../components/Icon'
import { TextField } from '../../components/TextField'
import { api, ApiError } from '../../lib/api'
import { type Device, KeysChangedError } from '../../lib/e2ee/device'
import type { GroupMember } from '../../lib/messages/groupApi'
import { useMyProfile } from '../../lib/myProfile'
import { addressOf, type PersonResult, searchPaths } from '../../lib/search'
import { type ActorSummary, actorName, type FriendView, type Page, serverOf } from '../../lib/views'
import { ChangedKeys } from './ChangedKeys'
import { ChatDialog } from './ChatDialog'
import { messagingErrorText } from './errors'
import styles from './Messages.module.css'

/** Wait this long after the last keystroke before looking people up. */
const SEARCH_DELAY = 300
const PAGE = 50
/** As many friends to choose from are enough; the rest are found by name. */
const ENOUGH = 20

type Props = {
  device: Device
  members: GroupMember[]
  onInvite: (who: ActorSummary) => Promise<void>
  onClose: () => void
}

/** People of this server who are not in the group yet, to invite one by one: friends to begin with, anyone by name. */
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
  const [people, setPeople] = useState<ActorSummary[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [invited, setInvited] = useState<ReadonlySet<string>>(new Set())
  const [failure, setFailure] = useState<{ who: ActorSummary; error: unknown } | null>(null)
  const [loadError, setLoadError] = useState<unknown>(null)
  // Those in the group when this opened; whom the person invites here stays, marked.
  const [inIt] = useState(() => new Set(members.map((member) => member.actor.url)))
  const here = serverOf(profile.handle)
  const address = addressOf(typed)
  // Someone of another server: nobody here has that address.
  const elsewhere = address && address.host !== here ? address.host : null
  const query = address ? address.name : typed.trim().replace(/^@/, '')

  useEffect(() => {
    if (elsewhere) return
    let live = true
    const timer = setTimeout(
      () => {
        const findFriends = async () => {
          const found: ActorSummary[] = []
          let cursor: string | null = null
          do {
            const params = new URLSearchParams({ limit: String(PAGE), ...(cursor && { cursor }) })
            const page: Page<FriendView> = await api<Page<FriendView>>(`/friends?${params}`)
            found.push(...page.items.map((friend) => friend.actor).filter((actor) => serverOf(actor.handle) === here && !inIt.has(actor.url)))
            cursor = page.nextCursor
          } while (cursor && found.length < ENOUGH)
          return found
        }
        const findAnyone = async () => {
          const { items } = await api<Page<PersonResult>>(`${searchPaths.people(query)}&limit=${PAGE}`)
          const invitable = items.filter(({ actor, local, self }) => local && !self && !inIt.has(actor.url))
          const isFriend = ({ friendship }: PersonResult) => Number(friendship === 'friends')
          return invitable.sort((a, b) => isFriend(b) - isFriend(a)).map(({ actor }) => actor)
        }
        ;(query ? findAnyone() : findFriends()).then(
          (found) => {
            if (!live) return
            setPeople(found)
            setLoadError(null)
          },
          (error: unknown) => live && setLoadError(error),
        )
      },
      query ? SEARCH_DELAY : 0,
    )
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [query, elsewhere, inIt, here])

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
      <p className={styles.dialogText}>{t('groupChats.invite.hint')}</p>
      <TextField
        label={t('groupChats.invite.search')}
        type="search"
        data-focus-first=""
        value={typed}
        autoComplete="off"
        autoCapitalize="none"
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
            {t('groupChats.invite.failed', { name: actorName(failure.who), reason: reasonOf(failure.error, t) })}
          </p>
        )
      )}
      {loadError !== null && (
        <p className={styles.error} role="alert">
          {messagingErrorText(loadError)}
        </p>
      )}
      {elsewhere && <p className={styles.dialogText}>{t('groupChats.invite.otherServer', { server: elsewhere })}</p>}
      {!elsewhere && people?.length === 0 && <p className={styles.dialogText}>{t(query ? 'groupChats.invite.noneFound' : 'groupChats.invite.none')}</p>}
      {!elsewhere && people && people.length > 0 && (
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

/** Why someone wasn't invited, said of them and not of the group. */
function reasonOf(error: unknown, t: TFunction): string {
  if (error instanceof ApiError && error.code === 'GROUP_CHAT_UNAVAILABLE') return t('groupChats.invite.unavailable')
  return messagingErrorText(error)
}

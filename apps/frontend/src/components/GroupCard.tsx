import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { api, ApiError, errorText } from '../lib/api'
import { joinGroup, leaveGroup, topicHref } from '../lib/groups'
import { ACCENT_TOKEN, initialOf } from '../lib/myProfile'
import { avatarColorOf, type GroupRole, type GroupSummary, type GroupView, type Membership } from '../lib/views'
import { Avatar } from './Avatar'
import { Button } from './Button'
import coverStyles from './CoverPattern.module.css'
import { Icon } from './Icon'
import { Card } from './Card'
import styles from './GroupCard.module.css'

/** The roles a card names; a plain member needs no mark. */
type MarkedRole = Exclude<GroupRole, 'member'>
const isMarked = (role: GroupRole): role is MarkedRole => role !== 'member'

type Props = {
  group: GroupSummary
  /** Called after the user joined, left, asked or answered an invitation. */
  onChange?: (membership: Membership | null) => void
}

/** A group in a list: its colour band, picture, name, topics and what the user can do. */
export function GroupCard({ group, onChange }: Props) {
  const { t } = useTranslation()
  const [membership, setMembership] = useState(group.membership)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const status = membership?.status
  const role = status === 'active' && membership && isMarked(membership.role) ? membership.role : null

  async function act(change: () => Promise<Membership | null>) {
    setBusy(true)
    setError('')
    try {
      const next = await change()
      setMembership(next)
      onChange?.(next)
    } catch (failure) {
      setError(errorText(failure))
      // A request approved or an invitation taken back meanwhile: read what it is now, so a retry is not the same mistake.
      if (failure instanceof ApiError && (failure.code === 'MEMBERSHIP_CHANGED' || failure.code === 'NOT_A_MEMBER')) {
        let current = membership
        try {
          current = (await api<GroupView>(`/groups/${encodeURIComponent(group.slug)}`)).membership
          setMembership(current)
        } catch {
          // Keep what is shown, and the error above.
        }
        onChange?.(current)
      }
    } finally {
      setBusy(false)
    }
  }

  const join = () => act(() => joinGroup(group.slug))
  const leave = (expect: 'pending' | 'invited') =>
    act(async () => {
      await leaveGroup(group.slug, expect)
      return null
    })

  return (
    <Card as="article" padded={false} className={styles.card}>
      <div
        className={`${coverStyles.patterned} ${styles.band}`}
        data-pattern={group.coverPattern}
        style={{ backgroundColor: `var(--color-${ACCENT_TOKEN[group.accent]})` }}
      />
      <div className={styles.body}>
        <div className={styles.head}>
          <Avatar
            initial={initialOf(group.name)}
            color={avatarColorOf(group.handle)}
            src={group.avatar?.smallUrl}
            size={52}
            shape="square"
            ring
            className={styles.avatar}
          />
          <div className={styles.names}>
            <Link to={`/g/${group.slug}`} className={styles.name}>
              {group.name}
            </Link>
            <div className={styles.handle}>{group.handle}</div>
          </div>
          {role && <span className={styles.role}>{t(`groupList.role.${role}`)}</span>}
        </div>
        <div className={styles.meta}>
          {t('group.members', { count: group.counts.members })} · {t(`group.joinPolicy.${group.joinPolicy}`)}
        </div>
        {group.description && <p className={styles.description}>{group.description}</p>}
        {group.topics.length > 0 && (
          <ul className={styles.topics} aria-label={t('group.topicsLabel')}>
            {group.topics.map((topic) => (
              <li key={topic}>
                <Link to={topicHref(topic)}>#{topic}</Link>
              </li>
            ))}
          </ul>
        )}
        <div className={styles.actions}>
          {status === 'active' ? (
            <span className={styles.state}>
              <Icon name="check" size={16} />
              {t('group.joined')}
            </span>
          ) : status === 'pending' ? (
            <>
              <span className={styles.state}>
                <Icon name="clock" size={16} />
                {t('group.requested')}
              </span>
              <Button variant="secondary" size="sm" disabled={busy} onClick={() => void leave('pending')}>
                {t('group.cancelRequest')}
              </Button>
            </>
          ) : status === 'invited' ? (
            <>
              <span className={styles.state}>{t('groupList.invited')}</span>
              <Button size="sm" disabled={busy} onClick={() => void join()}>
                {t('groupList.accept')}
              </Button>
              <Button variant="secondary" size="sm" disabled={busy} onClick={() => void leave('invited')}>
                {t('groupList.decline')}
              </Button>
            </>
          ) : status === 'banned' ? (
            <span className={styles.state}>{t('groupList.banned')}</span>
          ) : group.joinPolicy === 'invite' ? (
            <span className={styles.state}>
              <Icon name="lock" size={16} />
              {t('groupList.inviteOnly')}
            </span>
          ) : (
            <Button size="sm" disabled={busy} onClick={() => void join()}>
              {group.joinPolicy === 'request' ? t('group.askToJoin') : t('group.join')}
            </Button>
          )}
        </div>
        {error && (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        )}
      </div>
    </Card>
  )
}

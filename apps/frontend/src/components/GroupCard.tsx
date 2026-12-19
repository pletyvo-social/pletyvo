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

/** The fields a card shows that a group's page answers too; the page keeps its pictures and colours in `appearance`. */
const fromView = ({ slug, handle, name, description, topics, joinPolicy, appearance, counts, membership }: GroupView): GroupSummary => ({
  slug,
  handle,
  name,
  description,
  topics,
  joinPolicy,
  avatar: appearance.avatar,
  accent: appearance.accent,
  coverPattern: appearance.coverPattern,
  cover: appearance.cover,
  counts: { members: counts.members },
  membership,
})

/** A group in a list: its cover band, picture, name, topics and what the user can do. */
export function GroupCard({ group: initial, onChange }: Props) {
  const { t } = useTranslation()
  const [group, setGroup] = useState(initial)
  const membership = group.membership
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const status = membership?.status
  const role = status === 'active' && membership && isMarked(membership.role) ? membership.role : null

  async function act(change: () => Promise<Membership | null>) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const next = await change()
      setGroup((shown) => ({ ...shown, membership: next }))
      onChange?.(next)
      // A join or an accepted invitation changed the member count: read the group as it is now. A failed read keeps the new membership.
      // A list with an onChange reloads itself and drops this card, so the read would be wasted.
      if (!onChange && next?.status === 'active' && status !== 'active') {
        try {
          const fresh = await api<GroupView>(`/groups/${encodeURIComponent(group.slug)}`)
          setGroup(fromView(fresh))
        } catch {
          // The join worked; the count catches up on the next load.
        }
      }
    } catch (failure) {
      // A request approved or an invitation taken back meanwhile: read the group as it is now, so a retry is not the same mistake.
      if (failure instanceof ApiError && (failure.code === 'MEMBERSHIP_CHANGED' || failure.code === 'NOT_A_MEMBER')) {
        try {
          const fresh = await api<GroupView>(`/groups/${encodeURIComponent(group.slug)}`)
          setGroup(fromView(fresh))
          // The card shows the group as it is now: the error's advice to reload no longer applies.
          setError('')
          setNotice(t('groupList.membershipChanged'))
          onChange?.(fresh.membership)
          return
        } catch {
          // Keep what is shown, and the error below.
        }
        setError(errorText(failure))
        onChange?.(membership)
        return
      }
      setError(errorText(failure))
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
        data-pattern={group.cover ? 'none' : group.coverPattern}
        style={{ backgroundColor: `var(--color-${ACCENT_TOKEN[group.accent]})` }}
      >
        {group.cover && (
          <img src={group.cover.smallUrl} alt="" className={styles.bandImage} loading="lazy" decoding="async" />
        )}
      </div>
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
        {notice && <p role="status" className={styles.notice}>{notice}</p>}
        {error && (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        )}
      </div>
    </Card>
  )
}

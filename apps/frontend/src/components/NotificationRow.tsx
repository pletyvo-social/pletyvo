import { errorText } from '@pletyvo/api-client/api'
import { acceptFriend, dropFriendRequest } from '@pletyvo/core/friends'
import { failureKey, notificationMessage, notificationPath, readNotification, requestAnswered } from '@pletyvo/core/notifications'
import { useFormatRelative } from '@pletyvo/core/time'
import type { Friendship, NotificationView } from '@pletyvo/types'
import { useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { ActorAvatar } from './ActorAvatar'
import { Button } from './Button'
import { Icon } from './Icon'
import styles from './NotificationRow.module.css'

type Props = {
  view: NotificationView
  myHandle: string
  /** After the line was opened (it leads away): the bell closes. */
  onOpen?: () => void
  /**
   * The line changed here (a request answered): only the fields that
   * changed, so a read shown from a mark isn't stored as the server's.
   */
  onChange?: (id: string, change: Partial<NotificationView>) => void
  /** Shows a button that takes the line off the list. */
  onDismiss?: (view: NotificationView) => void
}

/**
 * One line of notifications: who, what, the start of the post, when, and a
 * dot while unread. Opening it marks it read. A friend request still waiting
 * has its answer buttons on the line.
 */
export function NotificationRow({ view, myHandle, onOpen, onChange, onDismiss }: Props) {
  const { t } = useTranslation()
  const formatRelative = useFormatRelative()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const link = useRef<HTMLAnchorElement>(null)
  const { key, values } = notificationMessage(view)
  const [first, second] = view.actors
  // A liked comment shows its own start, not its post's.
  const excerpt = (view.comment ?? view.post)?.excerpt ?? view.failedPost?.text
  const failedText = view.failedPost?.text
  const person = first?.handle ?? first?.username ?? ''

  function answered(friendship: Friendship) {
    requestAnswered(view.id, friendship)
    onChange?.(view.id, { friendship })
  }

  function open() {
    readNotification(view).catch(() => {
      // Still unread on the server: the line shows it again.
    })
    onOpen?.()
  }

  async function answer(accept: boolean) {
    setBusy(true)
    setError('')
    try {
      if (accept) await acceptFriend(person)
      else await dropFriendRequest(person, 'incoming')
      answered(accept ? 'friends' : 'none')
      // The buttons are gone: focus stays on the line, not lost to the page.
      link.current?.focus()
      await readNotification(view).catch(() => undefined)
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setBusy(false)
    }
  }

  async function copy(text: string) {
    setError('')
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
    } catch {
      setError(t('notifications.copyFailed'))
    }
  }

  const avatar = (actor: NonNullable<typeof first>, size: number, className?: string) => (
    <ActorAvatar actor={actor} size={size} className={className} />
  )

  return (
    <li className={view.read ? styles.row : `${styles.row} ${styles.unread}`}>
      <Link ref={link} to={notificationPath(view, myHandle)} className={styles.link} onClick={open}>
        <span className={styles.avatars}>
          {first && avatar(first, 40)}
          {second && view.actorCount > 1 && avatar(second, 24, styles.second)}
        </span>
        <span className={styles.body}>
          <span className={styles.text}>
            <Trans i18nKey={key} values={values} components={{ b: <b /> }} />
          </span>
          {view.failedPost && <span className={styles.reason}>{t(failureKey(view.failedPost.reason))}</span>}
          {excerpt && <span className={styles.excerpt}>{excerpt}</span>}
          <time dateTime={view.createdAt} className={styles.time}>
            {formatRelative(view.createdAt)}
          </time>
        </span>
        {!view.read && (
          <span className={styles.dot}>
            <span className="visually-hidden">{t('notifications.unread')}</span>
          </span>
        )}
      </Link>
      {failedText && (
        <div className={styles.actions}>
          <Button size="sm" variant="secondary" onClick={() => void copy(failedText)}>
            {copied ? t('notifications.textCopied') : t('notifications.copyText')}
          </Button>
        </div>
      )}
      {view.type === 'friend_request' && view.friendship === 'friends' && (
        <p className={styles.state}>{t('friends.areFriends')}</p>
      )}
      {view.type === 'friend_request' && view.friendship === 'incoming' && (
        <div className={styles.actions}>
          <Button size="sm" disabled={busy} onClick={() => void answer(true)}>
            {t('friends.accept')}
          </Button>
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => void answer(false)}>
            {t('friends.decline')}
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      {onDismiss && (
        <button type="button" className={styles.dismiss} aria-label={t('notifications.dismiss')} onClick={() => onDismiss(view)}>
          <Icon name="close" size={16} />
        </button>
      )}
    </li>
  )
}

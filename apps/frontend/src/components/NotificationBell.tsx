import { errorText } from '@pletyvo/api-client/api'
import { useMyProfile } from '@pletyvo/core/myProfile'
import { badgeText, loadRecent, readAllNotifications, useNotifications } from '@pletyvo/core/notifications'
import { type KeyboardEvent, useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate } from 'react-router'
import { Button } from './Button'
import { Icon } from './Icon'
import { NotificationRow } from './NotificationRow'
import styles from './NotificationBell.module.css'

/** Below this width the bell opens the notifications page, as the bottom menu's pages. */
const NARROW = '(max-width: 899px)'

/**
 * The bell beside the account menu: the unread count on it, and a panel of
 * the latest notifications with "Mark all as read". Opening the panel marks
 * nothing read: only the button or opening a line does.
 */
export function NotificationBell({ className }: { className?: string }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { profile } = useMyProfile()
  const { count, recent } = useNotifications()
  const [open, setOpen] = useState(false)
  const [markError, setMarkError] = useState('')
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLElement>(null)
  const panelId = useId()
  const titleId = useId()
  const unread = count ?? 0
  const badge = badgeText(unread)

  useEffect(() => {
    if (!open) return
    function outside(e: PointerEvent) {
      if (!root.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [open])

  function toggle() {
    if (window.matchMedia?.(NARROW).matches) {
      void navigate('/notifications')
      return
    }
    if (!open) {
      setMarkError('')
      void loadRecent()
    }
    setOpen((v) => !v)
  }

  function close() {
    setOpen(false)
    button.current?.focus()
  }

  function keys(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault()
      close()
    }
  }

  const items = recent.status === 'ready' ? recent.items : []
  const anyUnread = unread > 0 || items.some((item) => !item.read)

  async function markAll() {
    if (items.length === 0) return
    setMarkError('')
    try {
      // The newest line shown: one that arrives meanwhile stays unread.
      await readAllNotifications(items[0].id)
      // The button turns off: focus goes to the panel, not to the page.
      panel.current?.focus()
    } catch (failure) {
      setMarkError(errorText(failure))
    }
  }

  return (
    <div ref={root} className={styles.root} onKeyDown={open ? keys : undefined}>
      <button
        ref={button}
        type="button"
        className={[styles.bell, className].filter(Boolean).join(' ')}
        aria-label={unread > 0 ? t('notifications.bellUnread', { count: unread }) : t('notifications.bell')}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={toggle}
      >
        <Icon name="bell" />
        {badge && (
          <span className={styles.badge} aria-hidden="true">
            {badge}
          </span>
        )}
      </button>
      {open && (
        <section ref={panel} id={panelId} className={styles.panel} aria-labelledby={titleId} tabIndex={-1}>
          <header className={styles.head}>
            <h2 id={titleId} className={styles.title}>
              {t('notifications.title')}
            </h2>
            <Button size="sm" variant="secondary" disabled={!anyUnread || items.length === 0} onClick={() => void markAll()}>
              {t('notifications.markAllRead')}
            </Button>
          </header>
          {markError && (
            <p role="alert" className={styles.error}>
              {markError}
            </p>
          )}
          <div className={styles.scroll}>
            {recent.status === 'ready' ? (
              items.length > 0 ? (
                <ul className={styles.list}>
                  {items.map((view) => (
                    <NotificationRow key={view.id} view={view} myHandle={profile.handle} onOpen={() => setOpen(false)} />
                  ))}
                </ul>
              ) : (
                <p className={styles.note}>{t('notifications.empty.title')}</p>
              )
            ) : recent.status === 'failed' ? (
              <p role="alert" className={styles.note}>
                {t('notifications.loadFailed')} {errorText(recent.error)}
              </p>
            ) : (
              <p role="status" className={styles.note}>
                {t('app.loading')}
              </p>
            )}
          </div>
          <Link to="/notifications" className={styles.all} onClick={() => setOpen(false)}>
            {t('notifications.seeAll')}
          </Link>
        </section>
      )}
    </div>
  )
}

import { errorText, signOut } from '@pletyvo/api-client/api'
import { useAccountColorScheme } from '@pletyvo/core/accountColorScheme'
import { isAppPath } from '@pletyvo/core/appPath'
import { useE2eeNow } from '@pletyvo/core/e2ee/account'
import { useFriendSummary } from '@pletyvo/core/friends'
import { loadInstance } from '@pletyvo/core/instance'
import { useLiveNotifications } from '@pletyvo/core/liveNotifications'
import { emitMessageEvent } from '@pletyvo/core/messages/events'
import { isConversationShown } from '@pletyvo/core/messages/thread'
import { refreshUnreadMessages, useUnreadMessages } from '@pletyvo/core/messages/unread'
import { initialOf, nameOf, useMyProfile } from '@pletyvo/core/myProfile'
import { notificationsChanged, useNotifications } from '@pletyvo/core/notifications'
import { settleWithin } from '@pletyvo/core/settleWithin'
import { avatarColorOf, serverOf } from '@pletyvo/core/views'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router'
import { Avatar } from '../components/Avatar'
import { Icon, type IconName } from '../components/Icon'
import { InstallPrompt } from '../components/InstallPrompt'
import { LanguageSelect } from '../components/LanguageSelect'
import { Logo } from '../components/Logo'
import { Menu, type MenuEntry } from '../components/Menu'
import { NotificationBell } from '../components/NotificationBell'
import { NotificationPrompt } from '../components/NotificationPrompt'
import { showAppBadge } from '../lib/appBadge'
import { useKeyboardOpen } from '../lib/fitAboveKeyboard'
import { disablePush, syncPush } from '../lib/push'
import { useTheme } from '../theme/ThemeProvider'
import styles from './AppShell.module.css'

/** Group pages (/g/…) belong to the "Groups" section. */
const SECTION_ALIASES: Record<string, string> = { '/groups': '/g/' }

/** How long signing out waits for this device's push to be turned off. */
const PUSH_CLEANUP_MS = 3000

export function AppShell() {
  const { t } = useTranslation()
  const { pathname } = useLocation()
  const { profile } = useMyProfile()
  const navigate = useNavigate()
  const [signOutError, setSignOutError] = useState('')
  const requests = useFriendSummary()?.incoming ?? 0
  useLiveNotifications()
  useAccountColorScheme(useTheme())
  const { count: unreadNotifications } = useNotifications()
  const { messages: unreadMessages = 0, requests: messageRequests = 0, invitations: groupInvitations = 0 } = useUnreadMessages() ?? {}
  const typing = useKeyboardOpen()
  // On phones a conversation's own header stands in for the app's.
  const inChat = /^\/messages\/[^/]+/.test(pathname)
  // Turning messages on, or unlocking them, isn't interrupted by the app's own offers: they come after.
  const messagesReady = useE2eeNow().status === 'ready'
  const settingUpMessages = /^\/messages(\/|$)/.test(pathname) && !messagesReady

  // A browser subscribed to push belongs to this sign-in (renewed meanwhile, or signed in again).
  useEffect(() => {
    loadInstance()
      .then((info) => syncPush(info.pushKey))
      .catch(() => undefined)
  }, [])

  // The service worker: a notification clicked leads here, and one pushed
  // while the app is in front counts on the bell at once.
  useEffect(() => {
    const worker = navigator.serviceWorker
    if (!worker) return
    function message(event: MessageEvent) {
      const data = event.data as { type?: unknown; path?: unknown } | null
      if (data?.type === 'open' && typeof data.path === 'string' && isAppPath(data.path)) {
        void navigate(data.path)
        // Taken: the service worker doesn't load the page itself.
        event.ports[0]?.postMessage('opened')
      } else if (data?.type === 'notification') void notificationsChanged()
      else if (data?.type === 'message') {
        void refreshUnreadMessages()
        emitMessageEvent({ event: 'resync' })
      } else if (data?.type === 'messageShown' && typeof (data as { id?: unknown }).id === 'string') {
        // The service worker asks before showing a message's push: not for the chat in view.
        event.ports[0]?.postMessage(isConversationShown((data as { id: string }).id))
      }
    }
    worker.addEventListener('message', message)
    return () => worker.removeEventListener('message', message)
  }, [navigate])

  // The number on the installed app's icon. Not known yet (null), it keeps
  // what the last push put there; signing out takes it off (`appBadge`).
  useEffect(() => {
    if (unreadNotifications !== null) showAppBadge(unreadNotifications + unreadMessages)
  }, [unreadNotifications, unreadMessages])
  const inSection = (to: string, isActive: boolean) =>
    isActive || (SECTION_ALIASES[to] !== undefined && pathname.startsWith(SECTION_ALIASES[to]))
  const cx = (to: string) => ({ isActive }: { isActive: boolean }) =>
    inSection(to, isActive) ? `${styles.navLink} ${styles.active}` : styles.navLink
  const cxBottom = (to: string) => ({ isActive }: { isActive: boolean }) =>
    inSection(to, isActive) ? `${styles.bottomLink} ${styles.bottomActive}` : styles.bottomLink

  // What a number on a menu item stands for, read out instead of the number.
  const friendBadge = { badge: requests, badgeLabel: t('nav.friendRequests', { count: requests }) }
  const messageBadge = {
    badge: unreadMessages + messageRequests + groupInvitations,
    badgeLabel: [
      unreadMessages > 0 && t('nav.unread', { count: unreadMessages }),
      messageRequests > 0 && t('messages.list.waiting', { count: messageRequests }),
      groupInvitations > 0 && t('groupChats.invitation.waiting', { count: groupInvitations }),
    ]
      .filter(Boolean)
      .join(', '),
  }

  const side: { to: string; label: string; badge?: number; badgeLabel?: string }[] = [
    { to: '/me', label: t('nav.myPage') },
    { to: '/feed', label: t('nav.feed') },
    { to: '/friends', label: t('nav.friends'), ...friendBadge },
    { to: '/groups', label: t('nav.groups') },
    { to: '/messages', label: t('nav.messages'), ...messageBadge },
    { to: '/settings', label: t('nav.settings') },
  ]

  const bottom: { to: string; label: string; icon: IconName; badge?: number; badgeLabel?: string }[] = [
    { to: '/feed', label: t('nav.feed'), icon: 'feed' },
    { to: '/friends', label: t('nav.friends'), icon: 'friends', ...friendBadge },
    { to: '/groups', label: t('nav.groups'), icon: 'groups' },
    { to: '/messages', label: t('nav.messages'), icon: 'messages', ...messageBadge },
    { to: '/me', label: t('nav.me'), icon: 'me' },
  ]

  return (
    <div className={styles.shell} data-chat={inChat || undefined} data-typing={typing || undefined}>
      <header className={styles.header}>
        <div className={styles.headerInner}>
          <Logo />
          <form
            className={styles.search}
            role="search"
            onSubmit={(e) => {
              e.preventDefault()
              const q = new FormData(e.currentTarget).get('q')?.toString().trim()
              void navigate(q ? `/search?q=${encodeURIComponent(q)}` : '/search')
            }}
          >
            <label htmlFor="global-search" className="visually-hidden">
              {t('header.search')}
            </label>
            <input id="global-search" name="q" type="search" placeholder={t('header.searchPlaceholder')} enterKeyHint="search" />
          </form>
          <div className={styles.headerEnd}>
            <span className={styles.server}>{t('header.server', { host: serverOf(profile.handle) })}</span>
            <LanguageSelect className={styles.lang} />
            <NotificationBell />
            <Menu
              label={t('header.account')}
              buttonClassName={styles.account}
              trigger={
                <Avatar initial={initialOf(nameOf(profile))} color={avatarColorOf(profile.handle)} src={profile.avatarUrl} size={32} />
              }
              items={[
                { id: 'me', label: t('nav.myPage'), icon: 'me', onSelect: () => void navigate('/me') },
                { id: 'settings', label: t('nav.settings'), icon: 'settings', onSelect: () => void navigate('/settings') },
                // Administrators only, set apart: on phones this is their way to it.
                ...(profile.admin
                  ? ([
                      { id: 'moderationAbove', separator: true },
                      { id: 'moderation', label: t('nav.moderation'), icon: 'shield', onSelect: () => void navigate('/moderation') },
                      { id: 'moderationBelow', separator: true },
                    ] satisfies MenuEntry[])
                  : []),
                {
                  id: 'signOut',
                  label: t('header.signOut'),
                  icon: 'signOut',
                  onSelect: () => {
                    setSignOutError('')
                    // This device stops getting the person's notifications first,
                    // while there's still a token, but a stalled request doesn't
                    // keep it signed in. Signed out, `RequireSession` takes every
                    // tab to /login.
                    settleWithin(disablePush(), PUSH_CLEANUP_MS)
                      .then(() => signOut())
                      .catch((error: unknown) => setSignOutError(errorText(error)))
                  },
                },
              ]}
            />
            <Link to="/search" className={styles.searchButton} aria-label={t('header.search')}>
              <Icon name="search" />
            </Link>
          </div>
        </div>
      </header>

      <div className={styles.body}>
        <nav aria-label={t('nav.main')} className={styles.sideNav}>
          {side.map((item) => (
            <NavLink key={item.to} to={item.to} className={cx(item.to)}>
              {item.label}
              {item.badge ? (
                <span className={styles.badge}>
                  <span aria-hidden="true">{item.badge}</span>
                  <span className="visually-hidden">{item.badgeLabel}</span>
                </span>
              ) : null}
            </NavLink>
          ))}
          {profile.admin && (
            <>
              <hr className={styles.navDivider} />
              <NavLink to="/moderation" className={cx('/moderation')}>
                {t('nav.moderation')}
              </NavLink>
            </>
          )}
        </nav>

        <div className={styles.content}>
          {signOutError && (
            <p role="alert" className={styles.alert}>
              {t('header.signOutFailed')} {signOutError}
            </p>
          )}
          <Outlet />
        </div>
      </div>

      <nav aria-label={t('nav.bottom')} className={styles.bottomNav}>
        {bottom.map((item) => (
          <NavLink key={item.to} to={item.to} className={cxBottom(item.to)}>
            <span className={styles.bottomIcon}>
              <Icon name={item.icon} />
              {item.badge ? (
                <span className={styles.dot}>
                  <span aria-hidden="true">{item.badge > 99 ? '99+' : item.badge}</span>
                  <span className="visually-hidden">{item.badgeLabel}</span>
                </span>
              ) : null}
            </span>
            <span className={styles.bottomLabel}>{item.label}</span>
          </NavLink>
        ))}
      </nav>

      {!settingUpMessages && (
        <>
          <InstallPrompt />
          <NotificationPrompt />
        </>
      )}
    </div>
  )
}

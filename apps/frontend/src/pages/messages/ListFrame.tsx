import { useUnreadMessages } from '@pletyvo/core/messages/unread'
import type { TFunction } from 'i18next'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate } from 'react-router'
import { Button } from '../../components/Button'
import { Icon } from '../../components/Icon'
import styles from './Messages.module.css'

export type ListTab = 'chats' | 'requests' | 'groups'

/** Where the group chats are listed; one of them is `/messages/:id?list=groups`. */
export const GROUPS_PATH = '/messages?list=groups'

/** What the badge of groups counts, in words. */
const groupsSay = (t: TFunction, unread: number, invitations: number) =>
  [unread > 0 && t('nav.unread', { count: unread }), invitations > 0 && t('groupChats.invitation.waiting', { count: invitations })].filter(Boolean).join(', ')

/** The list beside a chat, whichever it is: its title, the button for a new one, and the tabs. */
export function ListFrame({ tab, newLabel, onNew, children }: { tab: ListTab; newLabel: string; onNew: () => void; children: ReactNode }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const unread = useUnreadMessages()
  const { messages = 0, groups = 0, requests = 0, invitations = 0 } = unread ?? {}
  const chats = messages - groups
  const tabs: { id: ListTab; label: string; badge: number; says: string }[] = [
    { id: 'chats', label: t('messages.list.chats'), badge: chats, says: t('nav.unread', { count: chats }) },
    { id: 'groups', label: t('groupChats.tab'), badge: groups + invitations, says: groupsSay(t, groups, invitations) },
    { id: 'requests', label: t('messages.list.requests'), badge: requests, says: t('messages.list.waiting', { count: requests }) },
  ]

  const choose = (to: ListTab) => {
    // The chat beside the list stays open, except that a group is none of the others, nor they a group.
    const stays = (to === 'groups') === (tab === 'groups')
    void navigate({ pathname: stays ? pathname : '/messages', search: to === 'chats' ? '' : `?list=${to}` }, { replace: true })
  }

  return (
    <section className={styles.list} aria-labelledby="messages-title">
      <div className={styles.listHead}>
        <h1 id="messages-title" className={styles.listTitle}>
          {t('nav.messages')}
        </h1>
        <Button variant="secondary" size="sm" className={styles.newWide} onClick={onNew}>
          {newLabel}
        </Button>
        <button type="button" className={styles.newNarrow} aria-label={newLabel} onClick={onNew}>
          <Icon name="plus" />
        </button>
      </div>
      <div role="tablist" aria-label={t('messages.list.label')} className={styles.tabs}>
        {tabs.map((item) => (
          <button key={item.id} type="button" role="tab" aria-selected={tab === item.id} className={styles.tab} onClick={() => choose(item.id)}>
            {item.label}
            {item.badge > 0 && (
              <span className={styles.tabBadge}>
                <span aria-hidden="true">{item.badge}</span>
                <span className="visually-hidden">{item.says}</span>
              </span>
            )}
          </button>
        ))}
      </div>
      {children}
    </section>
  )
}

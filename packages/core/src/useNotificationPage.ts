import { errorText } from '@pletyvo/api-client/api'
import type { NotificationView } from '@pletyvo/types'
import { useState } from 'react'
import { acceptFriend, dropFriendRequest } from './friends'
import {
  dismissNotification,
  type NotificationTab,
  readAllNotifications,
  readNotification,
  requestAnswered,
  useNotifications,
  withMarks,
} from './notifications'
import { useNotificationList } from './useNotificationList'

export const NOTIFICATION_TABS: readonly NotificationTab[] = ['all', 'friends', 'groups']

/** All of the user's notifications, by kind, with older ones on request. */
export function useNotificationPage() {
  // Read here, in another tab or in the bell: the marks lie over every page loaded.
  const { count, marks } = useNotifications()
  const [tab, setTab] = useState<NotificationTab>('all')
  const { loaded, restart, refreshOrThrow, loadMore, edit } = useNotificationList(tab)
  const [error, setError] = useState('')
  const list = loaded.status === 'ready' ? loaded.data : null
  const items = list ? withMarks(list.items, marks) : []

  async function take(step: () => Promise<void>): Promise<boolean> {
    setError('')
    try {
      await step()
      return true
    } catch (failure) {
      setError(errorText(failure))
      return false
    }
  }

  return {
    tab,
    choose: (next: NotificationTab) => {
      setError('')
      setTab(next)
    },
    loaded,
    /** Reads the list from the start, from "loading". */
    retry: restart,
    refreshOrThrow,
    loadMore,
    items,
    /** Why the last step failed. */
    error,
    /** There is something to mark read. */
    canMark: items.length > 0 && ((count ?? 0) > 0 || items.some((item) => !item.read)),
    /** Up to the newest line shown: one that arrives meanwhile stays unread. */
    markAll: () => (items.length > 0 ? take(() => readAllNotifications(items[0].id)) : Promise.resolve(false)),
    dismiss: (view: NotificationView) => take(() => dismissNotification(view)),
    /** A line changed here (a request answered). */
    changed: (id: string, change: Partial<NotificationView>) =>
      edit((all) => all.map((item) => (item.id === id ? { ...item, ...change } : item))),
  }
}

/**
 * One line of notifications, and the answer to the friend request it may be
 * about. `onChange` hears only the fields that changed, so a read shown from
 * a mark isn't stored as the server's.
 */
export function useNotificationLine(view: NotificationView, onChange?: (id: string, change: Partial<NotificationView>) => void) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [first] = view.actors
  const person = first?.handle ?? first?.username ?? ''

  /** Marks it read, as it is opened or answered. If that fails it is still unread on the server, and shown so again. */
  const read = () => void readNotification(view).catch(() => undefined)

  return {
    busy,
    error,
    setError,
    read,
    /** Accepts the friend request, or turns it down; whether that went through. */
    answer: async (accept: boolean): Promise<boolean> => {
      setBusy(true)
      setError('')
      try {
        if (accept) await acceptFriend(person)
        else await dropFriendRequest(person, 'incoming')
        const friendship = accept ? 'friends' : 'none'
        requestAnswered(view.id, friendship)
        onChange?.(view.id, { friendship })
        read()
        return true
      } catch (failure) {
        setError(errorText(failure))
        return false
      } finally {
        setBusy(false)
      }
    },
  }
}

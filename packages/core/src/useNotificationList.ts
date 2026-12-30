import type { NotificationView } from '@pletyvo/types'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { fetchNotifications, fetchShown, type NotificationTab, notificationsNow, useNotifications, withShown } from './notifications'
import { useList } from './query/useList'

/** One tab's notifications, page after page. */
export function useNotificationList(tab: NotificationTab) {
  const { changes } = useNotifications()
  /** The store's `changes` when the lines were last asked for, from the start or again. */
  const asked = useRef(0)
  const list = useList<NotificationView>(['notifications', tab], {
    first: () => {
      asked.current = notificationsNow().changes
      return fetchNotifications({ tab })
    },
    next: (cursor) => fetchNotifications({ tab, cursor }),
    idOf: (line) => line.id,
  })
  /** The list (its `start`) that is being read again, one read at a time: what changes meanwhile waits for it. */
  const [again, setAgain] = useState<number | null>(null)

  // Lines came or went since the ones shown were read (one withdrawn, read in a tab
  // that was hidden): read them again, down to the last one shown, new ones on top.
  const readAgain = useEffectEvent(async () => {
    const shown = list.now()
    if (!shown || again === shown.start || asked.current === changes) return
    asked.current = changes
    setAgain(shown.start)
    const downTo = shown.cursor
    const fresh = fetchShown(tab, { items: shown.items, nextCursor: downTo }).then((items) => ({ items, nextCursor: downTo }))
    await list
      .merge(fresh, (now, { items }) => ({ ...now, items: withShown({ items: now.items, nextCursor: now.cursor }, items, downTo).items }))
      // A failure waits for the next change (the minute poll while offline).
      .catch(() => undefined)
    setAgain((now) => (now === shown.start ? null : now))
  })
  useEffect(() => {
    void readAgain()
  }, [list.loaded, changes, again])

  return list
}

import { useEffect, useSyncExternalStore } from 'react'
import { api } from './api'
import { onSignedOut } from './session'
import { actorName, actorPath, type NotificationType, type NotificationView, type Page } from './views'

/*
 * Notifications: `/api/v1/notifications` (apps/backend/src/notifications).
 * The bell's count and latest lines live here, shared by the header and the
 * notifications page.
 */

/** The list page's tabs. Comments and likes come with those features. */
export type NotificationTab = 'all' | 'friends' | 'groups'

const TAB_TYPES: Record<Exclude<NotificationTab, 'all'>, NotificationType[]> = {
  friends: ['friend_request', 'friend_accepted'],
  groups: ['group_invite', 'group_join_request', 'group_join_approved'],
}

/** The types a tab shows; undefined for all of them. */
export function typesOf(tab: NotificationTab): NotificationType[] | undefined {
  return tab === 'all' ? undefined : TAB_TYPES[tab]
}

/**
 * The switches in settings, by kind: the types the server writes today.
 * Comments, likes, reposts and mentions join them with those features.
 */
export const SETTING_GROUPS: { id: 'friends' | 'posts' | 'groups'; types: NotificationType[] }[] = [
  { id: 'friends', types: ['friend_request', 'friend_accepted'] },
  { id: 'posts', types: ['wall_post'] },
  { id: 'groups', types: ['group_invite', 'group_join_request', 'group_join_approved'] },
]

/** `muted` with `type` turned off (`mute`) or on again. */
export function withMuted(muted: NotificationType[], type: NotificationType, mute: boolean): NotificationType[] {
  const rest = muted.filter((t) => t !== type)
  return mute ? [...rest, type] : rest
}

export type NotificationSettings = { mutedTypes: NotificationType[] }

export const updateNotificationSettings = (settings: NotificationSettings) =>
  api<NotificationSettings>('/notifications/settings', { method: 'PATCH', body: settings })

/** The badge on the bell: nothing for none, "99+" past 99 (the server counts up to 100). */
export function badgeText(count: number): string {
  if (count <= 0) return ''
  return count > 99 ? '99+' : String(count)
}

/** Types that show "and N others" when several people did it. */
const GROUPED: ReadonlySet<NotificationType> = new Set(['like', 'repost'])

type MessageKey = `notifications.text.${NotificationType}` | 'notifications.text.likeOthers' | 'notifications.text.repostOthers'

/** What a line says, for `<Trans i18nKey={key} values={values} components={{ b: <b /> }} />`. */
export function notificationMessage(view: NotificationView): {
  key: MessageKey
  values: { name: string; group: string; count?: number }
} {
  const name = view.actors[0] ? actorName(view.actors[0]) : '?'
  const group = view.group ? actorName(view.group) : ''
  const others = view.actorCount - 1
  if (GROUPED.has(view.type) && others > 0) {
    return { key: `notifications.text.${view.type as 'like' | 'repost'}Others`, values: { name, group, count: others } }
  }
  return { key: `notifications.text.${view.type}`, values: { name, group } }
}

/** Where a line leads: the wall the post is on, the group, or the person. */
export function notificationPath(view: NotificationView, myHandle: string): string {
  if (view.post) return actorPath(view.post.wall, myHandle)
  if (view.group) return actorPath(view.group, myHandle)
  return view.actors[0] ? actorPath(view.actors[0], myHandle) : '/notifications'
}

/** A page of the list, the latest first. */
export function fetchNotifications({
  tab = 'all',
  cursor,
  limit = 20,
}: { tab?: NotificationTab; cursor?: string | null; limit?: number } = {}): Promise<Page<NotificationView>> {
  const query = new URLSearchParams({ limit: String(limit) })
  const types = typesOf(tab)
  if (types) query.set('types', types.join(','))
  if (cursor) query.set('cursor', cursor)
  return api<Page<NotificationView>>(`/notifications?${query}`)
}

/** `items` with `view`'s group read: it and the ones before it. */
export function withRead(items: NotificationView[], id: string): NotificationView[] {
  return items.map((item) => (item.id === id ? { ...item, read: true } : item))
}

/** `items` with everything up to `upTo` read (ids sort by time). */
export function withAllRead(items: NotificationView[], upTo: string): NotificationView[] {
  return items.map((item) => (item.id <= upTo ? { ...item, read: true } : item))
}

/** The bell's lines: this many of the latest. */
const RECENT = 15

export type Recent =
  | { status: 'idle' | 'loading' }
  | { status: 'ready'; items: NotificationView[] }
  | { status: 'failed'; error: unknown }

type Snapshot = { count: number | null; recent: Recent }

let snapshot: Snapshot = { count: null, recent: { status: 'idle' } }
const listeners = new Set<() => void>()

function set(change: Partial<Snapshot>) {
  snapshot = { ...snapshot, ...change }
  for (const listener of listeners) listener()
}

function changeRecent(change: (items: NotificationView[]) => NotificationView[]) {
  if (snapshot.recent.status === 'ready') set({ recent: { status: 'ready', items: change(snapshot.recent.items) } })
}

// A new sign-in starts from nothing.
onSignedOut(() => set({ count: null, recent: { status: 'idle' } }))

/** Asks the server how many are unread. A failure keeps the last count. */
export async function refreshCount(): Promise<void> {
  try {
    const { count } = await api<{ count: number }>('/notifications/unread-count')
    if (count !== snapshot.count) {
      // Something came or went: the bell's lines are read again when it opens.
      set({ count, ...(snapshot.recent.status === 'ready' && count > (snapshot.count ?? 0) && { recent: { status: 'idle' } }) })
    }
  } catch {
    // Offline or signed out: the next poll tries again.
  }
}

/** Reads the bell's lines. */
export async function loadRecent(): Promise<void> {
  if (snapshot.recent.status !== 'ready') set({ recent: { status: 'loading' } })
  try {
    const page = await fetchNotifications({ limit: RECENT })
    set({ recent: { status: 'ready', items: page.items } })
  } catch (error) {
    set({ recent: { status: 'failed', error } })
  }
}

/** Marks a line read on the server and in the bell. */
export async function readNotification(view: NotificationView): Promise<void> {
  if (view.read) return
  changeRecent((items) => withRead(items, view.id))
  await api<void>(`/notifications/${view.id}/read`, { method: 'POST' })
  await refreshCount()
}

/** Marks read everything up to `upTo`: the newest line the person saw. */
export async function readAllNotifications(upTo: string): Promise<void> {
  changeRecent((items) => withAllRead(items, upTo))
  await api<void>('/notifications/read-all', { method: 'POST', body: { upTo } })
  await refreshCount()
}

/** Takes a line off the list. */
export async function dismissNotification(view: NotificationView): Promise<void> {
  await api<void>(`/notifications/${view.id}`, { method: 'DELETE' })
  changeRecent((items) => items.filter((item) => item.id !== view.id))
  await refreshCount()
}

/** Changes a line in the bell, as a page changed its own copy (a request accepted). */
export function updateRecent(view: NotificationView): void {
  changeRecent((items) => items.map((item) => (item.id === view.id ? view : item)))
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useNotifications(): Snapshot {
  return useSyncExternalStore(subscribe, () => snapshot, () => snapshot)
}

/** How often the count is asked for while the tab is in view. */
const POLL_MS = 60_000

/**
 * Keeps the bell's count fresh: at once, every minute while the tab is in
 * view, and as soon as it comes back into view.
 */
export function useUnreadCountPolling(): void {
  useEffect(() => {
    const poll = () => {
      if (document.visibilityState === 'visible') void refreshCount()
    }
    poll()
    const timer = setInterval(poll, POLL_MS)
    document.addEventListener('visibilitychange', poll)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', poll)
    }
  }, [])
}

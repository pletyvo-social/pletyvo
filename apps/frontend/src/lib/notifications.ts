import { useSyncExternalStore } from 'react'
import { api } from './api'
import { onSignedOut } from './session'
import { actorName, actorPath, type Friendship, type NotificationType, type NotificationView, type Page, serverOf } from './views'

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

/** What can be turned off: each notification type, and `message` (pushes of encrypted messages). */
export type MutableType = Exclude<NotificationType, 'post_failed'> | 'message'

/**
 * The switches in settings, by kind: the types the server writes today.
 * Mentions join them with that feature.
 */
export const SETTING_GROUPS: { id: 'friends' | 'posts' | 'groups' | 'messages'; types: MutableType[] }[] = [
  { id: 'friends', types: ['friend_request', 'friend_accepted'] },
  { id: 'posts', types: ['wall_post', 'comment', 'reply', 'like', 'reaction', 'repost'] },
  { id: 'groups', types: ['group_invite', 'group_join_request', 'group_join_approved'] },
  { id: 'messages', types: ['message'] },
]

/** `muted` with `type` turned off (`mute`) or on again. */
export function withMuted(muted: MutableType[], type: MutableType, mute: boolean): MutableType[] {
  const rest = muted.filter((t) => t !== type)
  return mute ? [...rest, type] : rest
}

export type NotificationSettings = { mutedTypes: MutableType[] }

export const updateNotificationSettings = (settings: NotificationSettings) =>
  api<NotificationSettings>('/notifications/settings', { method: 'PATCH', body: settings })

/** The badge on the bell: nothing for none, "99+" past 99 (the server counts up to 100). */
export function badgeText(count: number): string {
  if (count <= 0) return ''
  return count > 99 ? '99+' : String(count)
}

/** Types that show "and N others" when several people did it. */
const GROUPED: ReadonlySet<NotificationType> = new Set(['like', 'repost', 'reaction'])

type MessageKey =
  | `notifications.text.${NotificationType}`
  | 'notifications.text.likeOthers'
  | 'notifications.text.repostOthers'
  | 'notifications.text.commentLike'
  | 'notifications.text.commentLikeOthers'
  | 'notifications.text.reactionOthers'
  | 'notifications.text.reactionPlain'

/** What a line says, for `<Trans i18nKey={key} values={values} components={{ b: <b /> }} />`. */
export function notificationMessage(view: NotificationView): {
  key: MessageKey
  values: { name: string; group: string; count?: number; emoji?: string }
} {
  const name = view.actors[0] ? actorName(view.actors[0]) : '?'
  const group = view.group ? actorName(view.group) : ''
  const others = view.actorCount - 1
  // A like of a comment is about the comment, even though `post` is set too.
  if (view.type === 'like' && view.comment) {
    return others > 0
      ? { key: 'notifications.text.commentLikeOthers', values: { name, group, count: others } }
      : { key: 'notifications.text.commentLike', values: { name, group } }
  }
  if (GROUPED.has(view.type) && others > 0) {
    return { key: `notifications.text.${view.type as 'like' | 'repost' | 'reaction'}Others`, values: { name, group, count: others } }
  }
  // The emoji as it is now; once taken back, the line says no emoji.
  if (view.type === 'reaction') {
    return view.emoji
      ? { key: 'notifications.text.reaction', values: { name, group, emoji: view.emoji } }
      : { key: 'notifications.text.reactionPlain', values: { name, group } }
  }
  return { key: `notifications.text.${view.type}`, values: { name, group } }
}

/** Why a post wasn't published, for `post_failed`; the reasons without words of their own share one. */
export function failureKey(reason: string) {
  switch (reason) {
    case 'INVALID_VIDEO':
    case 'VIDEO_TOO_LONG':
    case 'INVALID_IMAGE':
      return `notifications.failure.${reason}` as const
    case 'UNSUPPORTED_MEDIA_TYPE':
      return 'notifications.failure.INVALID_IMAGE' as const
    case 'WALL_CLOSED':
    case 'NOT_A_MEMBER':
    case 'WALL_NOT_FOUND':
    case 'CANNOT_POST_AS':
      return 'notifications.failure.WALL_CLOSED' as const
    default:
      return 'notifications.failure.other' as const
  }
}

/**
 * Where a line leads: the post itself, the group (its requests, for a
 * request to join), or the person's page, here or on another server (by
 * their address). Anyone else of another server (not a person) leads to
 * the friends page.
 */
export function notificationPath(view: NotificationView, myHandle: string): string {
  if (view.type === 'post_failed') return '/notifications'
  if (view.post) return `/p/${view.post.id}`
  // A request to join is answered in the group's settings, where requests are.
  if (view.group && view.type === 'group_join_request') return `${actorPath(view.group, myHandle)}/settings/members`
  if (view.group) return actorPath(view.group, myHandle)
  const [first] = view.actors
  if (!first) return '/notifications'
  return serverOf(first.handle) === serverOf(myHandle) || first.type === 'person' ? actorPath(first, myHandle) : '/friends'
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

/** The most lines the server sends in one page. */
const MAX_LIMIT = 50

/** Room for lines that came since, so one read usually does. */
const ROOM = 10

/**
 * The lines a list shows, read again: from the top down to its last one
 * (`page.nextCursor`), or to the end when it shows them all. Lines that
 * came since are on top (a line someone joins moves there too, with a new
 * id); lines that went aren't there.
 */
export async function fetchShown(tab: NotificationTab, page: Page<NotificationView>): Promise<NotificationView[]> {
  const downTo = page.nextCursor
  const limit = Math.min(MAX_LIMIT, page.items.length + ROOM)
  const items: NotificationView[] = []
  let cursor: string | null = null
  for (;;) {
    const next = await fetchNotifications({ tab, cursor, limit })
    items.push(...next.items)
    const last = next.items.at(-1)
    if (!next.nextCursor || !last || (downTo !== null && last.id <= downTo)) break
    cursor = next.nextCursor
  }
  return downTo === null ? items : items.filter((item) => item.id >= downTo)
}

/**
 * `page` with the lines down to `downTo` (its `nextCursor` when `fresh` was
 * asked for) replaced by `fresh`. Older lines a "Show more" added meanwhile
 * stay, and so does where the next one starts.
 */
export function withShown(page: Page<NotificationView>, fresh: NotificationView[], downTo: string | null): Page<NotificationView> {
  const older = downTo === null ? [] : page.items.filter((item) => item.id < downTo)
  return { items: [...fresh, ...older], nextCursor: page.nextCursor }
}

/** The bell's lines: this many of the latest. */
const RECENT = 15

export type Recent =
  | { status: 'idle' | 'loading' }
  | { status: 'ready'; items: NotificationView[] }
  | { status: 'failed'; error: unknown }

/**
 * What this sign-in did to lines since they loaded, or heard another tab
 * did: laid over every copy of the list (the bell's, the page's, pages
 * loaded later), so none shows a line unread or there after it isn't.
 */
export type Marks = {
  /** Lines read: each with its group, up to it. */
  read: ReadonlySet<string>
  /** Everything up to this id is read (ids sort by time). */
  readUpTo: string | null
  /** Lines taken off the list. */
  dismissed: ReadonlySet<string>
  /**
   * Friend requests answered, by line: where the two stand since. Only over
   * `incoming`, which a copy loaded before the answer still says; any other
   * word from the server is newer.
   */
  answered: ReadonlyMap<string, Friendship>
}

const NO_MARKS: Marks = { read: new Set(), readUpTo: null, dismissed: new Set(), answered: new Map() }

/** `items` as the marks have them. */
export function withMarks(items: NotificationView[], marks: Marks): NotificationView[] {
  return items
    .filter((item) => !marks.dismissed.has(item.id))
    .map((item) => {
      let marked = item
      if (!item.read && (marks.read.has(item.id) || (marks.readUpTo !== null && item.id <= marks.readUpTo))) {
        marked = { ...marked, read: true }
      }
      const answer = item.friendship === 'incoming' ? marks.answered.get(item.id) : undefined
      if (answer) marked = { ...marked, friendship: answer }
      return marked
    })
}

type Snapshot = {
  count: number | null
  recent: Recent
  marks: Marks
  /** How many times lines came or went (`notificationsChanged`): a list read at a lower number may show old ones. */
  changes: number
}

/** The bell's lines as the server sent them: `snapshot.recent` has the marks on. */
let loaded: Recent = { status: 'idle' }
let marks = NO_MARKS
let changes = 0
let snapshot: Snapshot = { count: null, recent: loaded, marks, changes }
const listeners = new Set<() => void>()

function publish({ count = snapshot.count }: { count?: number | null } = {}) {
  const recent: Recent = loaded.status === 'ready' ? { status: 'ready', items: withMarks(loaded.items, marks) } : loaded
  snapshot = { count, recent, marks, changes }
  for (const listener of listeners) listener()
}

function mark(change: Partial<Marks>) {
  marks = { ...marks, ...change }
  publish()
}

/*
 * An answer is dropped when it comes after a newer question or a sign-out:
 * it would bring back what changed since, or show the last account's lines
 * to the next one.
 */
let countAsked = 0
let recentAsked = 0

// A new sign-in starts from nothing.
onSignedOut(() => {
  countAsked += 1
  recentAsked += 1
  loaded = { status: 'idle' }
  marks = NO_MARKS
  publish({ count: null })
})

/** Asks the server how many are unread. A failure keeps the last count. */
export async function refreshCount(): Promise<void> {
  const asked = ++countAsked
  try {
    const { count } = await api<{ count: number }>('/notifications/unread-count')
    // The bell reads its lines again each time it opens.
    if (asked === countAsked && count !== snapshot.count) publish({ count })
  } catch {
    // Offline or signed out: the next poll tries again.
  }
}

/** Reads the bell's lines. Reading them again and failing keeps the ones shown (offline: old lines, not an error). */
export async function loadRecent(): Promise<void> {
  const asked = ++recentAsked
  if (loaded.status !== 'ready') {
    loaded = { status: 'loading' }
    publish()
  }
  try {
    const page = await fetchNotifications({ limit: RECENT })
    if (asked !== recentAsked) return
    loaded = { status: 'ready', items: page.items }
  } catch (error) {
    if (asked !== recentAsked || loaded.status === 'ready') return
    loaded = { status: 'failed', error }
  }
  publish()
}

/** Marks a line read on the server and wherever it's shown; unread again if that fails. */
export async function readNotification(view: NotificationView): Promise<void> {
  if (view.read || marks.read.has(view.id)) return
  mark({ read: new Set(marks.read).add(view.id) })
  try {
    await api<void>(`/notifications/${view.id}/read`, { method: 'POST' })
  } catch (error) {
    const read = new Set(marks.read)
    read.delete(view.id)
    mark({ read })
    throw error
  }
  await refreshCount()
}

/** Marks read everything up to `upTo`: the newest line the person saw. */
export async function readAllNotifications(upTo: string): Promise<void> {
  const before = marks.readUpTo
  if (before === null || upTo > before) mark({ readUpTo: upTo })
  try {
    await api<void>('/notifications/read-all', { method: 'POST', body: { upTo } })
  } catch (error) {
    if (marks.readUpTo === upTo) mark({ readUpTo: before })
    throw error
  }
  await refreshCount()
}

/** Takes a line off the list. */
export async function dismissNotification(view: NotificationView): Promise<void> {
  await api<void>(`/notifications/${view.id}`, { method: 'DELETE' })
  mark({ dismissed: new Set(marks.dismissed).add(view.id) })
  await refreshCount()
}

/**
 * Lines came or went (the live stream, a push, a stream back after a
 * while): the count, and the bell's lines when it has them or is reading
 * them (that answer may predate the change; the new read drops it). Not
 * before the bell opens or after a failure: there are no lines to correct,
 * and the bell reads them when it opens. `changes` goes up, so a list the
 * page shows reads its lines again too.
 */
export async function notificationsChanged(): Promise<void> {
  changes += 1
  publish()
  if (loaded.status === 'ready' || loaded.status === 'loading') void loadRecent()
  await refreshCount()
}

/** Another tab read a line (`id`, up to it) or everything up to `upTo`. */
export async function readElsewhere({ id, upTo }: { id?: string; upTo?: string }): Promise<void> {
  if (id) mark({ read: new Set(marks.read).add(id) })
  if (upTo && (marks.readUpTo === null || upTo > marks.readUpTo)) mark({ readUpTo: upTo })
  await refreshCount()
}

/** Another tab dismissed line `id`: it goes from every copy of the list here too. */
export async function dismissedElsewhere(id: string): Promise<void> {
  mark({ dismissed: new Set(marks.dismissed).add(id) })
  await refreshCount()
}

/**
 * The friend request on line `id` was answered: every copy shows
 * `friendship`, the bell's and the page's, and ones loaded before the
 * answer that come back after it.
 */
export function requestAnswered(id: string, friendship: Friendship): void {
  mark({ answered: new Map(marks.answered).set(id, friendship) })
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** The count, the bell's lines and the marks as they are now, outside React. */
export function notificationsNow(): Snapshot {
  return snapshot
}

export function useNotifications(): Snapshot {
  return useSyncExternalStore(subscribe, notificationsNow, notificationsNow)
}

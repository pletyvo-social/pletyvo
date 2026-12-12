import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from './api'
import {
  loadRecent,
  notificationsChanged,
  notificationsNow,
  readAllNotifications,
  readNotification,
  refreshCount,
  requestAnswered,
  withMarks,
} from './notifications'
import { clearSession } from './session'
import type { NotificationView, Page } from './views'

vi.mock('./api', () => ({ api: vi.fn() }))

const apiMock = vi.mocked(api)

const view = (id: string, over: Partial<NotificationView> = {}): NotificationView => ({
  id,
  type: 'friend_request',
  actors: [],
  actorCount: 1,
  post: null,
  group: null,
  friendship: null,
  read: false,
  createdAt: '2026-12-12T10:00:00.000Z',
  ...over,
})
const page = (...items: NotificationView[]): Page<NotificationView> => ({ items, nextCursor: null })

/** An answer the test gives when it chooses. */
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const ids = () => {
  const { recent } = notificationsNow()
  return recent.status === 'ready' ? recent.items.map((item) => [item.id, item.read]) : recent.status
}

describe('the notification store', () => {
  beforeEach(() => {
    apiMock.mockReset()
    clearSession()
  })

  it("drops lines and a count asked for before signing out: they're the last account's", async () => {
    const lines = deferred<Page<NotificationView>>()
    const count = deferred<{ count: number }>()
    apiMock.mockReturnValueOnce(lines.promise).mockReturnValueOnce(count.promise)
    const loading = loadRecent()
    const counting = refreshCount()

    clearSession()
    lines.resolve(page(view('01')))
    count.resolve({ count: 3 })
    await Promise.all([loading, counting])

    expect(ids()).toBe('idle')
    expect(notificationsNow().count).toBeNull()
  })

  it('keeps the newer of two loads, whichever answers last', async () => {
    const older = deferred<Page<NotificationView>>()
    const newer = deferred<Page<NotificationView>>()
    apiMock.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise)
    const first = loadRecent()
    const second = loadRecent()

    newer.resolve(page(view('02'), view('01')))
    await second
    older.resolve(page(view('01')))
    await first

    expect(ids()).toEqual([
      ['02', false],
      ['01', false],
    ])
  })

  it('reads the lines again when they change during the first read, and drops that older answer', async () => {
    const older = deferred<Page<NotificationView>>()
    const newer = deferred<Page<NotificationView>>()
    apiMock.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise).mockResolvedValueOnce({ count: 2 })
    const loading = loadRecent()
    const changing = notificationsChanged()

    older.resolve(page(view('01')))
    await loading
    expect(ids()).toBe('loading')

    newer.resolve(page(view('02'), view('01')))
    await vi.waitFor(() =>
      expect(ids()).toEqual([
        ['02', false],
        ['01', false],
      ]),
    )
    await changing
    expect(notificationsNow().count).toBe(2)
  })

  it('reads only the count when the bell has no lines yet or failed to read them: it reads them when it opens', async () => {
    apiMock.mockResolvedValueOnce({ count: 1 })
    await notificationsChanged()
    expect(apiMock).toHaveBeenCalledTimes(1)
    expect(ids()).toBe('idle')

    apiMock.mockRejectedValueOnce(new Error('offline'))
    await loadRecent()
    apiMock.mockResolvedValueOnce({ count: 2 })
    await notificationsChanged()
    expect(apiMock).toHaveBeenCalledTimes(3)
    expect(apiMock).toHaveBeenLastCalledWith('/notifications/unread-count')
    expect(ids()).toBe('failed')
  })

  it('keeps the lines shown when reading them again fails, and reads them again at the next change', async () => {
    apiMock.mockResolvedValueOnce(page(view('01')))
    await loadRecent()
    apiMock.mockRejectedValueOnce(new Error('offline'))
    await loadRecent()
    expect(ids()).toEqual([['01', false]])

    apiMock.mockResolvedValueOnce(page(view('02'), view('01'))).mockResolvedValueOnce({ count: 2 })
    await notificationsChanged()
    await vi.waitFor(() =>
      expect(ids()).toEqual([
        ['02', false],
        ['01', false],
      ]),
    )
  })

  it('shows a line unread again when reading it fails, so a second click tries again', async () => {
    apiMock.mockResolvedValueOnce(page(view('01')))
    await loadRecent()

    apiMock.mockRejectedValueOnce(new Error('offline'))
    await expect(readNotification(view('01'))).rejects.toThrow('offline')
    expect(ids()).toEqual([['01', false]])

    apiMock.mockResolvedValueOnce(undefined).mockResolvedValueOnce({ count: 0 })
    await readNotification(view('01'))
    expect(apiMock).toHaveBeenCalledWith('/notifications/01/read', { method: 'POST' })
    expect(ids()).toEqual([['01', true]])
  })

  it('reads lines loaded later up to a read-all, and takes it back if that fails', async () => {
    apiMock.mockResolvedValueOnce(undefined).mockResolvedValueOnce({ count: 0 })
    await readAllNotifications('02')
    apiMock.mockResolvedValueOnce(page(view('03'), view('02'), view('01')))
    await loadRecent()
    expect(ids()).toEqual([
      ['03', false],
      ['02', true],
      ['01', true],
    ])

    apiMock.mockRejectedValueOnce(new Error('offline'))
    await expect(readAllNotifications('03')).rejects.toThrow('offline')
    expect(notificationsNow().marks.readUpTo).toBe('02')
  })

  it('keeps a request answered while the bell was reading its lines: the older answer brings no buttons back', async () => {
    apiMock.mockResolvedValueOnce(page(view('01', { friendship: 'incoming' })))
    await loadRecent()
    const older = deferred<Page<NotificationView>>()
    apiMock.mockReturnValueOnce(older.promise)
    const loading = loadRecent()

    requestAnswered('01', 'friends')
    older.resolve(page(view('02', { type: 'wall_post' }), view('01', { friendship: 'incoming' })))
    await loading

    const { recent } = notificationsNow()
    expect(recent.status === 'ready' && recent.items.map((item) => [item.id, item.friendship])).toEqual([
      ['02', null],
      ['01', 'friends'],
    ])

    clearSession()
    expect(notificationsNow().marks.answered.size).toBe(0)
  })
})

describe('withMarks', () => {
  const marks = { read: new Set<string>(), readUpTo: null, dismissed: new Set<string>(), answered: new Map() }

  it('reads marked lines and lines up to the cutoff, and drops dismissed ones', () => {
    const items = [view('04'), view('03'), view('02'), view('01')]
    expect(withMarks(items, { ...marks, read: new Set(['04']), readUpTo: '02', dismissed: new Set(['03']) })).toEqual([
      view('04', { read: true }),
      view('02', { read: true }),
      view('01', { read: true }),
    ])
  })

  it("shows an answered request answered over a copy loaded before, but not over the server's newer word", () => {
    const items = [view('03', { friendship: 'incoming' }), view('02', { friendship: 'none' }), view('01', { friendship: 'incoming' })]
    const answered = new Map([
      ['03', 'friends' as const],
      ['02', 'friends' as const],
    ])
    expect(withMarks(items, { ...marks, answered })).toEqual([
      view('03', { friendship: 'friends' }),
      view('02', { friendship: 'none' }),
      view('01', { friendship: 'incoming' }),
    ])
  })
})

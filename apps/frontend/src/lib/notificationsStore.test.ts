import { api } from '@pletyvo/api-client/api'
import { clearSession } from '@pletyvo/api-client/session'
import type { NotificationView, Page } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  dismissedElsewhere,
  fetchShown,
  loadRecent,
  notificationsChanged,
  notificationsNow,
  readAllNotifications,
  readNotification,
  refreshCount,
  requestAnswered,
  useNotifications,
  withMarks,
  withShown,
} from './notifications'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.mock('@pletyvo/api-client/api', () => ({ api: vi.fn() }))

const apiMock = vi.mocked(api)

const view = (id: string, over: Partial<NotificationView> = {}): NotificationView => ({
  id,
  type: 'friend_request',
  actors: [],
  actorCount: 1,
  post: null,
  group: null,
  comment: null,
  friendship: null,
  emoji: null,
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

  it('counts anew each time, drops the older answer, and keeps the last count when that fails', async () => {
    const older = deferred<{ count: number }>()
    apiMock.mockReturnValueOnce(older.promise).mockResolvedValueOnce({ count: 1 })
    const first = refreshCount()
    await refreshCount()
    older.resolve({ count: 2 })
    await first
    expect(notificationsNow().count).toBe(1)

    apiMock.mockRejectedValueOnce(new Error('offline'))
    await refreshCount()
    expect(notificationsNow().count).toBe(1)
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

  it("counts each change, bell or no bell, so the page's list knows to read its lines again", async () => {
    const before = notificationsNow().changes
    apiMock.mockResolvedValueOnce({ count: 1 })
    await notificationsChanged()
    expect(notificationsNow().changes).toBe(before + 1)
    expect(ids()).toBe('idle')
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

  it('takes a line dismissed in another tab off the bell and the lines loaded later, and counts again', async () => {
    apiMock.mockResolvedValueOnce(page(view('02'), view('01')))
    await loadRecent()

    apiMock.mockResolvedValueOnce({ count: 1 })
    await dismissedElsewhere('02')
    expect(ids()).toEqual([['01', false]])
    expect(apiMock).toHaveBeenLastCalledWith('/notifications/unread-count')
    expect(notificationsNow().count).toBe(1)

    apiMock.mockResolvedValueOnce(page(view('02'), view('01')))
    await loadRecent()
    expect(ids()).toEqual([['01', false]])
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

describe('useNotifications', () => {
  it('shows each change: the count, the lines, what was done with one, and a sign-out', async () => {
    let shown: ReturnType<typeof useNotifications> | undefined
    let renders = 0
    function Bell() {
      shown = useNotifications()
      renders += 1
      return null
    }
    const bell = () => [shown?.count, shown?.recent.status === 'ready' ? shown.recent.items.map((item) => [item.id, item.read]) : shown?.recent.status]
    clearSession()
    const root = createRoot(document.createElement('div'))
    act(() => root.render(createElement(Bell)))
    expect(bell()).toEqual([null, 'idle'])

    apiMock.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce(page(view('01')))
    await act(async () => void refreshCount())
    await act(async () => void loadRecent())
    expect(bell()).toEqual([1, [['01', false]]])

    const before = renders
    apiMock.mockResolvedValueOnce({ count: 1 })
    await act(async () => void refreshCount())
    expect(renders).toBe(before)

    apiMock.mockResolvedValueOnce(undefined).mockResolvedValueOnce({ count: 0 })
    await act(async () => void readNotification(view('01')))
    expect(bell()).toEqual([0, [['01', true]]])

    // Only a mark changes here: the count is the same.
    apiMock.mockResolvedValueOnce({ count: 0 })
    await act(async () => void dismissedElsewhere('01'))
    expect(bell()).toEqual([0, []])

    act(() => clearSession())
    expect(bell()).toEqual([null, 'idle'])
    act(() => root.unmount())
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

describe('fetchShown', () => {
  const twenty = Array.from({ length: 20 }, (_, i) => view(String(40 - i).padStart(2, '0')))

  it('reads the lines shown again down to the last one, in one read with room for new ones', async () => {
    // 40..21 shown, more below; since then 41 came, 30 went, and 22 joined by someone is 42 now.
    const now = [view('42'), view('41'), ...twenty.filter((item) => !['30', '22'].includes(item.id)), view('20'), view('19')]
    apiMock.mockResolvedValueOnce({ items: now.slice(0, 30), nextCursor: '13' })

    const fresh = await fetchShown('friends', { items: twenty, nextCursor: '21' })

    expect(apiMock).toHaveBeenCalledTimes(1)
    expect(apiMock).toHaveBeenCalledWith('/notifications?limit=30&types=friend_request%2Cfriend_accepted')
    expect(fresh.map((item) => item.id)).toEqual(now.filter((item) => item.id >= '21').map((item) => item.id))
  })

  it('reads on past a full page, at most as many as the server sends at once, until the last one shown', async () => {
    const shown = Array.from({ length: 60 }, (_, i) => view(String(160 - i)))
    apiMock
      .mockResolvedValueOnce({ items: [view('170'), ...shown.slice(0, 49)], nextCursor: '112' })
      .mockResolvedValueOnce({ items: [...shown.slice(49), view('100')], nextCursor: '100' })

    const fresh = await fetchShown('all', { items: shown, nextCursor: '101' })

    expect(apiMock.mock.calls.map(([path]) => path)).toEqual(['/notifications?limit=50', '/notifications?limit=50&cursor=112'])
    expect(fresh.map((item) => item.id)).toEqual(['170', ...shown.map((item) => item.id)])
  })

  it('reads to the end when the list shows every line', async () => {
    apiMock.mockResolvedValueOnce(page(view('03'), view('01')))

    const fresh = await fetchShown('all', page(view('02'), view('01')))

    expect(apiMock).toHaveBeenCalledWith('/notifications?limit=12')
    expect(fresh.map((item) => item.id)).toEqual(['03', '01'])
  })
})

describe('withShown', () => {
  it('puts the lines read again in place of the ones shown down to where they were read', () => {
    expect(withShown({ items: [view('03'), view('02')], nextCursor: '02' }, [view('04'), view('02')], '02')).toEqual({
      items: [view('04'), view('02')],
      nextCursor: '02',
    })
  })

  it('keeps older lines a "Show more" added meanwhile, and where the next one starts', () => {
    const shown = { items: [view('03'), view('02'), view('01'), view('00')], nextCursor: '00' }
    expect(withShown(shown, [view('04'), view('03')], '02')).toEqual({
      items: [view('04'), view('03'), view('01'), view('00')],
      nextCursor: '00',
    })
  })
})

import { ApiError } from '@pletyvo/api-client/api'
import { clearSession } from '@pletyvo/api-client/session'
import type { NotificationView } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { askedServer, type AskedServer } from './test/askedServer'
import { useNotificationLine, useNotificationPage } from './useNotificationPage'

let server: AskedServer
vi.mock('@pletyvo/api-client/api', async (original) => ({
  ...(await original<typeof import('@pletyvo/api-client/api')>()),
  api: (path: string, options?: object) => server.api(path, options),
}))

const lost = new ApiError(0, 'NETWORK_ERROR', 'Offline.')
const line = (id: string, over: Partial<NotificationView> = {}) =>
  ({
    id,
    type: 'wall_post',
    actors: [{ id: 'taras', type: 'person', username: 'taras', handle: '@taras@b.example', displayName: 'Taras' }],
    actorCount: 1,
    friendship: null,
    read: false,
    ...over,
  }) as NotificationView
const page = (...items: NotificationView[]) => ({ items, nextCursor: null })
const ALL = '/notifications?limit=20'
const COUNT = '/notifications/unread-count'

let root: Root
beforeEach(() => {
  clearSession()
  server = askedServer()
  root = createRoot(document.createElement('div'))
})
afterEach(() => {
  act(() => root.unmount())
  clearSession()
})

describe('the page', () => {
  let shown: ReturnType<typeof useNotificationPage>
  const lines = () => shown.items.map(({ id, read }) => `${id}${read ? '' : '*'}`)
  beforeEach(() => act(() => root.render(createElement(() => ((shown = useNotificationPage()), null)))))

  it('marks all read up to the newest line shown', async () => {
    expect(shown.canMark).toBe(false)
    await server.answer(ALL, page(line('3'), line('2', { read: true }), line('1')))
    expect(shown.canMark).toBe(true)
    await act(async () => void shown.markAll())
    expect(lines()).toEqual(['3', '2', '1'])
    await server.answer('POST /notifications/read-all', undefined)
    expect(server.asked).toContain('POST /notifications/read-all {"upTo":"3"}')
    await server.answer(COUNT, { count: 0 })
    expect(shown.canMark).toBe(false)
  })

  it('has the lines unread again when that fails, and says why until another tab is chosen', async () => {
    await server.answer(ALL, page(line('1')))
    await act(async () => void shown.markAll())
    await server.fail('POST /notifications/read-all', lost)
    expect(lines()).toEqual(['1*'])
    expect(shown.error).not.toBe('')
    act(() => shown.choose('friends'))
    expect(shown.error).toBe('')
    expect(shown.tab).toBe('friends')
  })

  it('takes a line off the list once the server has', async () => {
    await server.answer(ALL, page(line('2'), line('1')))
    const went = vi.fn()
    await act(async () => void shown.dismiss(shown.items[0]).then(went))
    expect(lines()).toEqual(['2*', '1*'])
    await server.answer('DELETE /notifications/2', undefined)
    await server.answer(COUNT, { count: 1 })
    expect(lines()).toEqual(['1*'])
    expect(went).toHaveBeenCalledWith(true)

    await act(async () => void shown.dismiss(shown.items[0]).then(went))
    await server.fail('DELETE /notifications/1', lost)
    expect(lines()).toEqual(['1*'])
    expect(shown.error).not.toBe('')
    expect(went).toHaveBeenLastCalledWith(false)
  })
})

describe('a line', () => {
  const asks = line('7', { type: 'friend_request', friendship: 'incoming' })
  const changed = vi.fn()
  let one: ReturnType<typeof useNotificationLine>
  beforeEach(() => {
    changed.mockReset()
    act(() => root.render(createElement(() => ((one = useNotificationLine(asks, changed)), null))))
  })

  it.each([
    [true, `POST /friends/requests/${encodeURIComponent('@taras@b.example')}/accept`, 'friends'],
    [false, `DELETE /friends/requests/${encodeURIComponent('@taras@b.example')}?direction=incoming`, 'none'],
  ])('answers a friend request (%s), and is read', async (accept, request, friendship) => {
    const went = vi.fn()
    await act(async () => void one.answer(accept).then(went))
    expect(one.busy).toBe(true)
    await server.answer(request, {})
    expect(changed).toHaveBeenCalledWith('7', { friendship })
    // The line has changed by then: it doesn't wait for the mark.
    expect(went).toHaveBeenCalledWith(true)
    expect(one.busy).toBe(false)
    expect(server.asked).toContain('POST /notifications/7/read')
  })

  it('says why an answer failed', async () => {
    const went = vi.fn()
    await act(async () => void one.answer(true).then(went))
    await server.fail(`POST /friends/requests/${encodeURIComponent('@taras@b.example')}/accept`, lost)
    expect(one.error).not.toBe('')
    expect(changed).not.toHaveBeenCalled()
    expect(went).toHaveBeenCalledWith(false)
    expect(server.asked).toHaveLength(1)
  })

  it('is read once opened, and says nothing of a mark that failed', async () => {
    act(() => one.read())
    await server.fail('POST /notifications/7/read', lost)
    expect(one.error).toBe('')
  })
})

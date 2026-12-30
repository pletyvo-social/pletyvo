import { clearSession } from '@pletyvo/api-client/session'
import { MyProfileContext, type MyProfileStore } from '@pletyvo/core/myProfile'
import { notificationsChanged } from '@pletyvo/core/notifications'
import { askedServer, type AskedServer } from '@pletyvo/core/test/askedServer'
import type { NotificationView } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { NotificationsPage } from './NotificationsPage'

let server: AskedServer
vi.mock('@pletyvo/api-client/api', async (original) => ({
  ...(await original<typeof import('@pletyvo/api-client/api')>()),
  // How many are unread is the bell's own question: it stays open here.
  api: (path: string, options?: object) => (path === '/notifications/unread-count' ? new Promise(() => {}) : server.api(path, options)),
}))

const store = { profile: { username: 'serhii', handle: '@serhii@pletyvo.test', displayName: '' }, save: vi.fn() } as unknown as MyProfileStore

/** Someone wrote on the wall; the id is their name, so that a test sees the lines. */
const line = (id: string, over: Partial<NotificationView> = {}) =>
  ({
    id,
    type: 'wall_post',
    actors: [{ id: `a${id}`, type: 'person', username: `n${id}`, handle: `@n${id}@pletyvo.test`, displayName: id, url: '', avatar: null, persona: null }],
    actorCount: 1,
    post: null,
    group: null,
    comment: null,
    friendship: null,
    emoji: null,
    read: false,
    createdAt: '2026-12-12T10:00:00.000Z',
    ...over,
  }) as NotificationView
const lines = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, i) => line(String(from - i)))
const page = (items: NotificationView[], nextCursor: string | null = null) => ({ items, nextCursor })

const ALL = '/notifications?limit=20'
const FRIENDS = '/notifications?limit=20&types=friend_request%2Cfriend_accepted'

describe('NotificationsPage', () => {
  let root: Root
  let container: HTMLElement

  const open = () =>
    act(() =>
      root.render(createElement(MyProfileContext, { value: store }, createElement(MemoryRouter, null, createElement(NotificationsPage)))),
    )
  const shown = () => [...container.querySelectorAll('li b')].map((name) => name.textContent)
  const button = (name: string) => [...container.querySelectorAll('button')].find((one) => one.textContent === name)
  const press = (name: string) => act(async () => (button(name) ?? expect.fail(`no button "${name}"`)).click())
  /** Lines came or went: the live stream says so, not what they are. */
  const changed = () => act(async () => void notificationsChanged())
  const ids = (from: number, to: number) => lines(from, to).map((item) => item.id)

  beforeEach(async () => {
    await i18n.changeLanguage('en')
    clearSession()
    server = askedServer()
    container = document.createElement('div')
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    clearSession()
  })

  it('reads a tab’s first page once, and older ones on request', async () => {
    open()
    expect(container.textContent).toContain('Loading')
    await server.answer(ALL, page(lines(60, 41), '41'))
    expect(shown()).toEqual(ids(60, 41))
    await press('Show more')
    await server.answer(`${ALL}&cursor=41`, page(lines(41, 30)))
    expect(shown()).toEqual(ids(60, 30))
    expect(button('Show more')).toBeUndefined()
    expect(server.asked).toEqual([`GET ${ALL}`, `GET ${ALL}&cursor=41`])
  })

  it('offers to try again when a page couldn’t be read', async () => {
    open()
    await server.fail(ALL, new Error('lost'))
    expect(shown()).toEqual([])
    await press('Try again')
    await server.answer(ALL, page(lines(60, 41), '41'))
    await press('Show more')
    await server.fail(`${ALL}&cursor=41`, new Error('lost'))
    expect(shown()).toEqual(ids(60, 41))
    await press('Try again')
    await server.answer(`${ALL}&cursor=41`, page(lines(40, 40)))
    expect(shown()).toEqual(ids(60, 40))
  })

  it('starts another tab from "loading", and drops what the one before still asked for', async () => {
    open()
    await press('Friends')
    await server.answer(ALL, page(lines(60, 41)))
    expect(shown()).toEqual([])
    await server.answer(FRIENDS, page(lines(12, 11), '11'))
    expect(shown()).toEqual(['12', '11'])

    await press('Show more')
    await press('All')
    await server.answer(ALL, page(lines(60, 59)))
    await server.answer(`${FRIENDS}&cursor=11`, page(lines(10, 9)))
    expect(shown()).toEqual(['60', '59'])
  })

  it('reads the lines shown again when some came or went, in one read down to the last one', async () => {
    open()
    await server.answer(ALL, page(lines(60, 41), '41'))
    await changed()
    // The lines stay meanwhile, and what changes now waits.
    expect(shown()).toEqual(ids(60, 41))
    await changed()
    await changed()
    expect(server.asked).toEqual([`GET ${ALL}`, 'GET /notifications?limit=30'])
    await server.answer('/notifications?limit=30', page([line('61'), ...lines(59, 35)], '35'))
    expect(shown()).toEqual(['61', ...ids(59, 41)])

    // Once more for the two that waited.
    expect(server.asked).toHaveLength(3)
    await server.answer('/notifications?limit=30', page([line('62'), line('61'), ...lines(59, 35)], '35'))
    expect(shown()).toEqual(['62', '61', ...ids(59, 41)])
    expect(server.asked).toHaveLength(3)
  })

  it('keeps older lines added while the ones shown are read again', async () => {
    open()
    await server.answer(ALL, page(lines(60, 41), '41'))
    await changed()
    await press('Show more')
    await server.answer(`${ALL}&cursor=41`, page(lines(40, 21), '21'))
    await server.answer('/notifications?limit=30', page([line('61'), ...lines(60, 35)], '35'))
    expect(shown()).toEqual(['61', ...ids(60, 21)])
    await press('Show more')
    expect(server.asked.at(-1)).toBe(`GET ${ALL}&cursor=21`)
  })

  it('keeps the lines when reading them again fails, until the next change', async () => {
    open()
    await server.answer(ALL, page(lines(60, 59)))
    await changed()
    await server.fail('/notifications?limit=12', new Error('offline'))
    expect(shown()).toEqual(['60', '59'])
    expect(server.asked).toHaveLength(2)
    await changed()
    await server.answer('/notifications?limit=12', page([line('60')]))
    expect(shown()).toEqual(['60'])
  })

  it('reads them again at once for a change that came while that read failed', async () => {
    open()
    await server.answer(ALL, page(lines(60, 59)))
    await changed()
    await changed()
    await server.fail('/notifications?limit=12', new Error('offline'))
    expect(server.asked).toHaveLength(3)
    await server.answer('/notifications?limit=12', page([line('60')]))
    expect(shown()).toEqual(['60'])
  })

  it('reads again at once when something changed while the first page was on its way', async () => {
    open()
    await changed()
    expect(server.asked).toEqual([`GET ${ALL}`])
    await server.answer(ALL, page(lines(60, 59)))
    expect(server.asked).toEqual([`GET ${ALL}`, 'GET /notifications?limit=12'])
  })

  it('shows a request answered on its line, also after the lines are read again', async () => {
    const asks = (friendship: NotificationView['friendship']) => line('60', { type: 'friend_request', friendship })
    open()
    await server.answer(ALL, page([asks('incoming')]))
    await press('Accept')
    await server.answer('POST /friends/requests/%40n60%40pletyvo.test/accept', undefined)
    expect(button('Accept')).toBeUndefined()
    expect(container.querySelector('li')!.textContent).toContain('Friends')
    await changed()
    // An answer from before: it knows nothing of it yet.
    await server.answer('/notifications?limit=11', page([asks('incoming')]))
    expect(button('Accept')).toBeUndefined()
    expect(container.querySelector('li')!.textContent).toContain('Friends')
  })
})

import { ApiError } from '@pletyvo/api-client/api'
import { clearSession } from '@pletyvo/api-client/session'
import type { FriendView } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { askedServer, type AskedServer } from './test/askedServer'
import { serversShown, useFriends } from './useFriends'

let server: AskedServer
vi.mock('@pletyvo/api-client/api', async (original) => ({
  ...(await original<typeof import('@pletyvo/api-client/api')>()),
  api: (path: string, options?: object) => server.api(path, options),
}))

const friendOf = (username: string, more: Partial<FriendView> = {}, host = 'a.example') =>
  ({
    actor: { id: `id-${username}`, type: 'person', username, handle: `@${username}@${host}`, displayName: username },
    friendship: 'friends',
    since: '2026-12-01T10:00:00.000Z',
    mutualFriends: 0,
    message: null,
    ...more,
  }) as FriendView
const page = (...items: FriendView[]) => ({ items, nextCursor: null })
const ALL = '/friends?limit=50'
const INCOMING = '/friends/requests?direction=incoming&limit=50'
const at = (username: string, host = 'a.example') => encodeURIComponent(`@${username}@${host}`)

let root: Root
let friends: ReturnType<typeof useFriends>
const open = vi.fn()
const names = () => (friends.loaded.status === 'ready' ? friends.loaded.data.items.map(({ actor }) => actor.username) : friends.loaded.status)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  open.mockReset()
  server = askedServer()
  root = createRoot(document.createElement('div'))
  act(() => root.render(createElement(() => ((friends = useFriends('@me@a.example', open)), null))))
})
afterEach(() => {
  act(() => root.unmount())
  // The counts are shared: one still asked for would hold the next test's up.
  clearSession()
  vi.useRealTimers()
})

it('searches once typing pauses, without the spaces around', async () => {
  await server.answer(ALL, page(friendOf('olena')))
  expect(friends.filtering).toBe(false)
  act(() => friends.setSearch('ta'))
  await act(() => vi.advanceTimersByTimeAsync(200))
  act(() => friends.setSearch(' taras '))
  await act(() => vi.advanceTimersByTimeAsync(299))
  expect(server.asked.filter((one) => one.includes('query'))).toEqual([])
  await act(() => vi.advanceTimersByTimeAsync(1))
  await server.answer(`${ALL}&query=taras`, page())
  expect(friends.filtering).toBe(true)
  expect(names()).toEqual([])
})

it('shows the friends on one server, and all of them when it is chosen again', async () => {
  await server.answer(ALL, page(friendOf('olena')))
  act(() => friends.chooseServer('b.example'))
  await server.answer(`${ALL}&server=b.example`, page(friendOf('bob', {}, 'b.example')))
  expect(names()).toEqual(['bob'])
  expect(friends.filtering).toBe(true)
  act(() => friends.chooseServer('b.example'))
  await server.answer(ALL, page(friendOf('olena')))
  expect(friends.server).toBe('')
})

it('filters no requests', async () => {
  await server.answer(ALL, page(friendOf('olena')))
  act(() => friends.chooseServer('b.example'))
  act(() => friends.choose('incoming'))
  await server.answer(INCOMING, page())
  expect(friends.filtering).toBe(false)
})

it.each([
  ['accept', `POST /friends/requests/${at('olena')}/accept`, ['olena', 'taras']],
  ['decline', `DELETE /friends/requests/${at('olena')}?direction=incoming`, ['taras']],
  ['cancel', `DELETE /friends/requests/${at('olena')}?direction=outgoing`, ['taras']],
  ['end', `DELETE /friends/${at('olena')}`, ['taras']],
] as const)('can %s, and counts again', async (step, request, left) => {
  const olena = friendOf('olena', { friendship: 'incoming' })
  await server.answer(ALL, page(olena, friendOf('taras')))
  const went = vi.fn()
  await act(async () => void friends[step](olena).then(went))
  expect(friends.isBusy(olena)).toBe(true)
  expect(friends.isBusy(friendOf('taras'))).toBe(false)
  expect(server.asked.at(-1)).toBe(request)
  await server.answer(request, {})
  expect(names()).toEqual(left)
  expect(friends.isBusy(olena)).toBe(false)
  expect(went).toHaveBeenCalledWith(true)
  expect(server.asked.at(-1)).toBe('GET /friends/summary')
})

it('says why a step failed at the one it was about, until the next', async () => {
  const [olena, taras] = [friendOf('olena'), friendOf('taras')]
  await server.answer(ALL, page(olena, taras))
  const went = vi.fn()
  await act(async () => void friends.end(olena).then(went))
  await server.fail(`DELETE /friends/${at('olena')}`, new ApiError(0, 'NETWORK_ERROR', 'Offline.'))
  expect(friends.errorOf(olena)).not.toBe('')
  expect(friends.errorOf(taras)).toBe('')
  expect(went).toHaveBeenCalledWith(false)
  expect(names()).toEqual(['olena', 'taras'])
  act(() => friends.choose('incoming'))
  expect(friends.errorOf(olena)).toBe('')
})

it('opens the conversation with a friend, or says why it can’t', async () => {
  const bob = friendOf('bob', {}, 'b.example')
  await server.answer(ALL, page(bob))
  await act(async () => void friends.write(bob))
  await server.answer('POST /conversations', { id: 'c1' })
  expect(open).toHaveBeenCalledWith('/messages/c1')

  await act(async () => void friends.write(bob))
  await server.fail('POST /conversations', new ApiError(403, 'MESSAGES_CLOSED', 'They take no messages.'))
  expect(friends.errorOf(bob)).toBe('They take no messages.')
  expect(open).toHaveBeenCalledOnce()
})

const servers = (...domains: string[]) => domains.map((domain) => ({ domain, local: false, friends: 1 }))
const shown = (...args: Parameters<typeof serversShown>) => {
  const { shown, rest } = serversShown(...args)
  return [shown.map(({ domain }) => domain).join(''), rest]
}
it('shows a few servers, and how many more there are', () => {
  expect(shown(servers('a', 'b', 'c', 'd', 'e'), '', false)).toEqual(['abc', 2])
  expect(shown(servers('a', 'b', 'c', 'd', 'e'), '', true)).toEqual(['abcde', 0])
  // "1 more" takes as much room as the server itself.
  expect(shown(servers('a', 'b', 'c', 'd'), '', false)).toEqual(['abcd', 0])
  // The chosen one stays in sight.
  expect(shown(servers('a', 'b', 'c', 'd', 'e'), 'e', false)).toEqual(['abce', 1])
})

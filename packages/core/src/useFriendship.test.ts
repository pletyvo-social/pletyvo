import { ApiError } from '@pletyvo/api-client/api'
import type { Friendship } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { askedServer, type AskedServer } from './test/askedServer'
import { useFriendship } from './useFriendship'

let server: AskedServer
vi.mock('@pletyvo/api-client/api', async (original) => ({
  ...(await original<typeof import('@pletyvo/api-client/api')>()),
  api: (path: string, options?: object) => server.api(path, options),
}))

const AT = `/friends/requests/${encodeURIComponent('@taras@b.example')}`
let root: Root
let friendship: ReturnType<typeof useFriendship>
const changed = vi.fn()
const stand = (now: Friendship) =>
  act(() => root.render(createElement(() => ((friendship = useFriendship('@taras@b.example', now, changed)), null))))

beforeEach(() => {
  changed.mockReset()
  server = askedServer()
  root = createRoot(document.createElement('div'))
})
afterEach(() => act(() => root.unmount()))

it('asks to be friends, says where that leaves the two, and counts friends and requests again', async () => {
  stand('none')
  const went = vi.fn()
  await act(async () => void friendship.ask().then(went))
  expect(friendship.busy).toBe(true)
  expect(server.asked).toEqual(['POST /friends/requests {"address":"@taras@b.example"}'])
  // They had asked first: friends at once.
  await server.answer('POST /friends/requests', { friendship: 'friends' })
  expect(changed).toHaveBeenCalledWith('friends')
  expect(went).toHaveBeenCalledWith(true)
  expect(friendship.busy).toBe(false)
  expect(server.asked.at(-1)).toBe('GET /friends/summary')
})

it('accepts their request', async () => {
  stand('incoming')
  await act(async () => void friendship.accept())
  await server.answer(`POST ${AT}/accept`, { friendship: 'friends' })
  expect(changed).toHaveBeenCalledWith('friends')
})

it.each([
  ['turns down theirs', 'incoming', 'incoming'],
  ['takes back its own', 'requested', 'outgoing'],
] as const)('%s, and only that one', async (_, now, direction) => {
  stand(now)
  await act(async () => void friendship.drop())
  await server.answer(`DELETE ${AT}?direction=${direction}`, undefined)
  expect(changed).toHaveBeenCalledWith('none')
})

it('ends a friendship', async () => {
  stand('friends')
  await act(async () => void friendship.end())
  await server.answer(`DELETE /friends/${encodeURIComponent('@taras@b.example')}`, undefined)
  expect(changed).toHaveBeenCalledWith('none')
})

it('says why a step failed, until the next one, and leaves things as they were', async () => {
  stand('none')
  const went = vi.fn()
  await act(async () => void friendship.ask().then(went))
  await server.fail('POST /friends/requests', new ApiError(0, 'NETWORK_ERROR', 'No connection'))
  expect(friendship).toMatchObject({ busy: false, error: 'No connection' })
  expect(went).toHaveBeenCalledWith(false)
  expect(changed).not.toHaveBeenCalled()
  await act(async () => void friendship.ask())
  expect(friendship.error).toBe('')
})

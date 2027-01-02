import { ApiError } from '@pletyvo/api-client/api'
import type { FriendLookup } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useFriendLookup, whyNotFound } from './friendLookup'
import { askedServer, type AskedServer } from './test/askedServer'

let server: AskedServer
vi.mock('@pletyvo/api-client/api', async (original) => ({
  ...(await original<typeof import('@pletyvo/api-client/api')>()),
  api: (path: string, options?: object) => server.api(path, options),
}))

const person = (username: string, host = 'a.example', more: Partial<FriendLookup> = {}): FriendLookup => ({
  actor: {
    id: `https://${host}/users/${username}`,
    type: 'person',
    username,
    handle: `@${username}@${host}`,
    displayName: username,
    verified: false,
    url: `https://${host}/@${username}`,
    avatar: null,
    persona: null,
  },
  friendship: 'none',
  since: null,
  mutualFriends: 0,
  message: null,
  summary: null,
  ...more,
})
const lookedUp = (address: string) => `/friends/lookup?address=${encodeURIComponent(address)}`

let root: Root
let adding: ReturnType<typeof useFriendLookup>
const changed = vi.fn()

const type = (text: string) => act(() => adding.type(text))
const pause = (ms = 400) => act(() => vi.advanceTimersByTimeAsync(ms))
/** Types an address and waits for the pause after which it is asked for. */
async function lookUp(address: string, found: FriendLookup) {
  type(address)
  await pause()
  await server.answer(lookedUp(address), found)
}
const shown = () => (adding.lookup.status === 'found' ? adding.lookup.person.actor.username : adding.lookup.status)
const standing = () => (adding.lookup.status === 'found' ? adding.lookup.person.friendship : null)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  changed.mockReset()
  server = askedServer()
  root = createRoot(document.createElement('div'))
  act(() => root.render(createElement(() => ((adding = useFriendLookup('@me@a.example', changed)), null))))
})
afterEach(() => {
  act(() => root.unmount())
  vi.useRealTimers()
})

it('looks an address up once typing pauses', async () => {
  expect(shown()).toBe('idle')
  type('ole')
  expect(shown()).toBe('searching')
  await pause(300)
  type(' olena ')
  await pause(300)
  expect(server.asked).toEqual([])
  await pause(100)
  expect(server.asked).toEqual([`GET ${lookedUp('olena')}`])
  await server.answer(lookedUp('olena'), person('olena'))
  expect(shown()).toBe('olena')
})

it.each(['ole na', 'a@b@c', '@', 'olena@'])('asks nobody for %j, which is no address', async (address) => {
  type(address)
  await pause()
  expect(shown()).toBe('invalid')
  expect(server.asked).toEqual([])
})

it("an answer to an earlier address doesn't replace a later one", async () => {
  type('olena')
  await pause()
  type('taras')
  await pause()
  await server.answer(lookedUp('taras'), person('taras'))
  await server.answer(lookedUp('olena'), person('olena'))
  expect(shown()).toBe('taras')
})

it('names who and where an address means, on the own server when it says none', () => {
  type('@olena')
  expect(adding.names).toEqual({ name: 'olena', server: 'a.example' })
  type('olena@b.example')
  expect(adding.names).toEqual({ name: 'olena', server: 'b.example' })
})

it('asks again for the same address when told to', async () => {
  type('olena@b.example')
  await pause()
  await server.fail(lookedUp('olena@b.example'), new ApiError(502, 'SERVER_UNREACHABLE', 'Silent.'))
  expect(shown()).toBe('failed')
  act(() => adding.again())
  expect(shown()).toBe('searching')
  await pause()
  await server.answer(lookedUp('olena@b.example'), person('olena', 'b.example'))
  expect(shown()).toBe('olena')
})

it('sends a request with its note, and shows that it was sent', async () => {
  await lookUp('olena', person('olena'))
  act(() => adding.write('  Hi, from the choir  '))
  act(() => void adding.send())
  expect(adding.busy).toBe(true)
  expect(server.asked.at(-1)).toBe('POST /friends/requests {"address":"@olena@a.example","message":"Hi, from the choir"}')
  await server.answer('POST /friends/requests', { ...person('olena'), friendship: 'requested', message: 'Hi, from the choir' })
  expect(standing()).toBe('requested')
  expect(adding.message).toBe('')
  expect(adding.busy).toBe(false)
  expect(changed).toHaveBeenCalledOnce()
  expect(server.asked.at(-1)).toBe('GET /friends/summary')
})

it('keeps the note when a request fails, and says why', async () => {
  await lookUp('olena', person('olena'))
  act(() => adding.write('Hi'))
  act(() => void adding.send())
  await server.fail('POST /friends/requests', new ApiError(422, 'PROFILE_NOT_FEDERATED', 'They cannot see you.'))
  expect(adding.error).toBe('They cannot see you.')
  expect(adding.message).toBe('Hi')
  expect(adding.busy).toBe(false)
  expect(changed).not.toHaveBeenCalled()
  // Another address: neither was about them.
  type('taras')
  expect(adding.error).toBe('')
  expect(adding.message).toBe('')
})

it('accepts the request of someone who asked first', async () => {
  await lookUp('olena', person('olena', 'a.example', { friendship: 'incoming', message: 'Hi' }))
  act(() => void adding.send())
  expect(server.asked).toHaveLength(1)
  act(() => void adding.accept())
  await server.answer(`POST /friends/requests/${encodeURIComponent('@olena@a.example')}/accept`, { ...person('olena'), friendship: 'friends' })
  expect(standing()).toBe('friends')
  expect(changed).toHaveBeenCalledOnce()
})

it('looks again when a request was sent while its address was looked up', async () => {
  await lookUp('olena', person('olena'))
  act(() => void adding.send())
  type('@olena')
  await pause()
  await server.answer('POST /friends/requests', { ...person('olena'), friendship: 'requested' })
  // The answer may have been read before the request was there.
  await server.answer(lookedUp('@olena'), person('olena'))
  expect(shown()).toBe('searching')
  await server.answer(lookedUp('@olena'), person('olena', 'a.example', { friendship: 'requested' }))
  expect(standing()).toBe('requested')
})

it('starts over, and an answer from before changes nothing', async () => {
  await lookUp('olena', person('olena'))
  act(() => void adding.send())
  act(() => adding.reset())
  expect(shown()).toBe('idle')
  expect(adding.busy).toBe(false)
  await server.fail('POST /friends/requests', new Error('offline'))
  expect(adding.error).toBe('')
  expect(adding.typed).toBe('')
})

it('tells apart why nobody was found', () => {
  expect(whyNotFound(new ApiError(422, 'FRIEND_SELF', 'You.'))).toEqual({ why: 'self' })
  expect(whyNotFound(new ApiError(404, 'PROFILE_NOT_FOUND', 'None.'))).toEqual({ why: 'notFound' })
  expect(whyNotFound(new ApiError(404, 'ACTOR_NOT_FOUND', 'None.'))).toEqual({ why: 'notFound' })
  expect(whyNotFound(new ApiError(429, 'RATE_LIMITED', 'Too many.'))).toEqual({ why: 'said', words: 'Too many.' })
  expect(whyNotFound(new ApiError(502, 'SERVER_UNREACHABLE', 'Silent.'))).toEqual({ why: 'noAnswer', words: 'Silent.' })
  expect(whyNotFound(new ApiError(0, 'NETWORK_ERROR', 'Offline.'))).toEqual({ why: 'noAnswer' })
  expect(whyNotFound(new TypeError('broken'))).toEqual({ why: 'noAnswer' })
})

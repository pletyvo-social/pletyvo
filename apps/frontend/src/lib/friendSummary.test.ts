import { clearSession } from '@pletyvo/api-client/session'
import { device } from '@pletyvo/api-client/test/device'
import type { FriendSummary } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { askedServer, type AskedServer } from '../test/askedServer'
import { refreshFriendSummary, useFriendSummary } from './friends'

let server: AskedServer
vi.mock('@pletyvo/api-client/api', async (original) => ({
  ...(await original<typeof import('@pletyvo/api-client/api')>()),
  api: (path: string, options?: object) => server.api(path, options),
}))

const SUMMARY = '/friends/summary'
const counts = (friends: number) => ({ friends, incoming: 0, outgoing: 0, servers: [] }) as FriendSummary

describe('the counts of friends', () => {
  let root: Root
  let shown: (FriendSummary | null)[]

  function Badge({ at }: { at: number }) {
    shown[at] = useFriendSummary()
    return null
  }
  /** Two places show the counts: the menu and the page. */
  const open = () => act(() => root.render([createElement(Badge, { key: 0, at: 0 }), createElement(Badge, { key: 1, at: 1 })]))
  const friends = () => shown.map((one) => one?.friends ?? null)
  const changed = () => act(async () => void refreshFriendSummary())
  const comeBack = () => act(async () => device.show(true))

  beforeEach(() => {
    clearSession()
    server = askedServer()
    shown = []
    root = createRoot(document.createElement('div'))
  })

  afterEach(() => {
    act(() => root.unmount())
    clearSession()
  })

  it('are read once for every place that shows them', async () => {
    open()
    expect(friends()).toEqual([null, null])
    await server.answer(SUMMARY, counts(3))
    expect(friends()).toEqual([3, 3])
    expect(server.asked).toHaveLength(1)
  })

  it('are read once more after changes made while a read is under way, however many', async () => {
    open()
    await changed()
    await changed()
    await changed()
    expect(server.asked).toHaveLength(1)
    await server.answer(SUMMARY, counts(3))
    expect(server.asked).toHaveLength(2)
    await server.answer(SUMMARY, counts(4))
    expect(friends()).toEqual([4, 4])
    expect(server.asked).toHaveLength(2)

    // And the same again, each time.
    await changed()
    await changed()
    expect(server.asked).toHaveLength(3)
    await server.answer(SUMMARY, counts(5))
    expect(server.asked).toHaveLength(4)
    await server.answer(SUMMARY, counts(6))
    expect(friends()).toEqual([6, 6])
    expect(server.asked).toHaveLength(4)

    // One change on its own: one read.
    await changed()
    await server.answer(SUMMARY, counts(7))
    expect(friends()).toEqual([7, 7])
    expect(server.asked).toHaveLength(5)
  })

  it('stay when reading them again fails, and are read when the app comes back', async () => {
    open()
    await server.answer(SUMMARY, counts(3))
    await comeBack()
    // Two places ask, one read.
    expect(server.asked).toHaveLength(2)
    await server.fail(SUMMARY, new Error('offline'))
    expect(friends()).toEqual([3, 3])
    await comeBack()
    await server.answer(SUMMARY, counts(5))
    expect(friends()).toEqual([5, 5])
  })

  it('go at sign-out, and a read under way neither counts nor is followed by another', async () => {
    open()
    await server.answer(SUMMARY, counts(3))
    await changed()
    await changed()
    act(() => clearSession())
    expect(friends()).toEqual([null, null])
    await server.answer(SUMMARY, counts(4))
    expect(friends()).toEqual([null, null])
    expect(server.asked).toHaveLength(2)
  })
})

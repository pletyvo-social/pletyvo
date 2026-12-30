import type { GroupProfile } from '@pletyvo/e2ee'
import type { GroupChat } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GroupDevice } from '../e2ee/groupDevice'
import { askedServer, type AskedServer } from '../../test/askedServer'
import { emitMessageEvent } from './events'
import { type GroupList, useGroupList } from './groupList'

let server: AskedServer
vi.mock('@pletyvo/api-client/api', async (original) => ({
  ...(await original<typeof import('@pletyvo/api-client/api')>()),
  api: (path: string, options?: object) => server.api(path, options),
}))

const LIST = '/group-chats'
const chat = (id: string) => ({ id }) as GroupChat
const items = (...ids: string[]) => ({ items: ids.map(chat), nextCursor: null })

describe('useGroupList', () => {
  let root: Root
  let list: GroupList
  /** What the device makes of a group's name; undefined: its key couldn't be asked for. */
  let names: Record<string, string | null | undefined | Promise<string>>
  let device: GroupDevice

  function Probe() {
    list = useGroupList(device)
    return null
  }

  const open = () => act(async () => root.render(createElement(Probe)))
  const event = (name: 'group_chat' | 'message_reaction') =>
    act(async () => {
      emitMessageEvent({ event: name, conversationId: 'g1', messageId: 'm1' })
      await vi.advanceTimersByTimeAsync(1000)
    })
  const named = () => Object.fromEntries([...list.profiles].map(([id, profile]) => [id, profile && (profile as { name: string }).name]))

  beforeEach(() => {
    vi.useFakeTimers()
    server = askedServer()
    names = { g1: 'Rowers', g2: null }
    device = {
      profile: async ({ id }: GroupChat) => {
        const name = await names[id]
        if (name === undefined) throw new Error('silent server')
        return name === null ? null : ({ name } as unknown as GroupProfile)
      },
    } as GroupDevice
    root = createRoot(document.createElement('div'))
  })

  afterEach(() => {
    act(() => root.unmount())
    vi.useRealTimers()
  })

  it('reads the groups once, then decrypts their names here', async () => {
    await open()
    expect(list).toMatchObject({ status: 'loading', items: [] })
    await server.answer(LIST, items('g1', 'g2'))
    expect(list.status).toBe('ready')
    expect(list.items.map((item) => item.id)).toEqual(['g1', 'g2'])
    expect(named()).toEqual({ g1: 'Rowers', g2: null })
    expect(server.asked).toEqual([`GET ${LIST}`])
  })

  it('reads again for an event, once for a burst, and not for a reaction', async () => {
    await open()
    await server.answer(LIST, items('g1'))
    await event('message_reaction')
    expect(server.asked).toHaveLength(1)
    await act(async () => {
      for (let i = 0; i < 3; i += 1) emitMessageEvent({ event: 'group_chat', conversationId: 'g1' })
      await vi.advanceTimersByTimeAsync(1000)
    })
    expect(server.asked).toHaveLength(2)
    // What is shown stays meanwhile.
    expect(list).toMatchObject({ status: 'ready', items: [{ id: 'g1' }] })
    await server.answer(LIST, items('g2', 'g1'))
    expect(list.items.map((item) => item.id)).toEqual(['g2', 'g1'])
  })

  it('keeps a name shown before when it can’t be asked for now', async () => {
    await open()
    await server.answer(LIST, items('g1'))
    names.g1 = undefined
    await act(async () => list.reload())
    await server.answer(LIST, items('g1', 'g3'))
    expect(named()).toEqual({ g1: 'Rowers', g3: null })
  })

  it('shows the newest name, whichever is decrypted last', async () => {
    let late!: (name: string) => void
    names.g1 = new Promise((resolve) => (late = resolve))
    await open()
    await server.answer(LIST, items('g1'))
    names.g1 = 'Rowers of Lutsk'
    await act(async () => list.reload())
    await server.answer(LIST, items('g1'))
    expect(named()).toEqual({ g1: 'Rowers of Lutsk' })
    await act(async () => late('Rowers'))
    expect(named()).toEqual({ g1: 'Rowers of Lutsk' })
  })

  it('says that the first read failed, and keeps the groups when a later one does', async () => {
    const lost = new Error('lost')
    await open()
    await server.fail(LIST, lost)
    expect(list).toMatchObject({ status: 'failed', error: lost })
    await act(async () => list.retry())
    expect(list.status).toBe('loading')
    await server.answer(LIST, items('g1'))
    await act(async () => list.reload())
    await server.fail(LIST, lost)
    expect(list).toMatchObject({ status: 'ready', items: [{ id: 'g1' }] })
  })

  it('shows only the newest of two reads', async () => {
    await open()
    await act(async () => list.reload())
    await server.answer(LIST, items('g1'))
    expect(list.status).toBe('loading')
    await server.answer(LIST, items('g2'))
    expect(list.items.map((item) => item.id)).toEqual(['g2'])
  })
})

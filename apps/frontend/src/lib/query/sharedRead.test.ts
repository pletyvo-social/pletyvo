import { clearSession, signedIn } from '@pletyvo/api-client/session'
import { tokenFor } from '@pletyvo/api-client/test/session'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { askedServer, type AskedServer } from '../../test/askedServer'
import { scoped, sessionClient } from './client'
import { type Shared, sharedRead } from './sharedRead'

const lost = new Error('lost')

describe('sharedRead', () => {
  let server: AskedServer
  let root: Root
  /** What every render of the component showed. */
  let shown: Shared<string[]>[]
  const things = sharedRead<string[]>('things', () => server.api('/things'))
  const ready = (...data: string[]) => ({ status: 'ready', data })

  function Place() {
    shown.push(things.use())
    return null
  }

  beforeEach(() => {
    clearSession()
    signedIn({ accessToken: tokenFor('olena'), expiresIn: 900 })
    server = askedServer()
    shown = []
    root = createRoot(document.createElement('div'))
  })

  afterEach(() => {
    act(() => root.unmount())
    clearSession()
  })

  it('has nothing until someone asks, and then what the server says', async () => {
    expect(things.now()).toEqual({ status: 'idle' })
    void things.ask()
    expect(things.now()).toEqual({ status: 'loading' })
    await server.answer('/things', ['a'])
    expect(things.now()).toEqual(ready('a'))
    expect(server.asked).toHaveLength(1)
    // Kept apart from another server's.
    expect(sessionClient().getQueryData(scoped(['shared', 'things']))).toEqual(['a'])
  })

  it('drops an answer to an older question', async () => {
    void things.ask()
    void things.ask()
    await server.answer('/things', ['older'])
    expect(things.now()).toEqual({ status: 'loading' })
    await server.answer('/things', ['newer'])
    expect(things.now()).toEqual(ready('newer'))
  })

  it('keeps what it has when a later read fails, and says so when it has nothing', async () => {
    void things.ask()
    await server.fail('/things', lost)
    expect(things.now()).toEqual({ status: 'failed', error: lost })
    void things.ask()
    expect(things.now()).toEqual({ status: 'loading' })
    await server.answer('/things', ['a'])
    void things.ask()
    expect(things.now()).toEqual(ready('a'))
    await server.fail('/things', lost)
    expect(things.now()).toEqual(ready('a'))
  })

  it('shares a read under way with who joins it, and reads when there is none', async () => {
    let settled = 0
    const done = () => void (settled += 1)
    void things.join().then(done)
    void things.join().then(done)
    expect(things.reading()).toBe(true)
    expect(server.asked).toHaveLength(1)
    await server.answer('/things', ['a'])
    expect(settled).toBe(2)
    expect(things.reading()).toBe(false)
    void things.join()
    expect(server.asked).toHaveLength(2)
  })

  it('lets go of an overtaken question at once: it does not wait for the newer answer', async () => {
    let settled = ''
    void things.ask().then(() => (settled += 'older '))
    void things.ask().then(() => (settled += 'newer '))
    await act(async () => undefined)
    expect(settled).toBe('older ')
    await server.answer('/things', ['older'])
    await server.answer('/things', ['newer'])
    expect(settled).toBe('older newer ')
    expect(things.now()).toEqual(ready('newer'))
  })

  it('keeps a change made here during a read that a newer question overtakes', async () => {
    void things.ask()
    await server.answer('/things', ['a'])
    void things.ask()
    things.edit((held = []) => ['new', ...held])
    void things.ask()
    expect(things.now()).toEqual(ready('new', 'a'))
    await server.fail('/things', lost)
    await server.fail('/things', lost)
    expect(things.now()).toEqual(ready('new', 'a'))
  })

  it('never rejects, also when a newer question or a sign-out overtakes it', async () => {
    const settled = Promise.all([things.ask(), things.join(), things.ask()])
    clearSession()
    await expect(settled).resolves.toBeDefined()
  })

  it('is empty after a sign-out, and an answer still on its way changes nothing', async () => {
    void things.ask()
    await server.answer('/things', ['mine'])
    void things.ask()
    clearSession()
    expect(things.now()).toEqual({ status: 'idle' })
    signedIn({ accessToken: tokenFor('taras'), expiresIn: 900 })
    await server.answer('/things', ['mine too'])
    expect(things.now()).toEqual({ status: 'idle' })
  })

  it('takes changes made here, before anything was read too', async () => {
    things.edit((held = []) => ['new', ...held])
    expect(things.now()).toEqual(ready('new'))
    void things.ask()
    await server.answer('/things', ['a'])
    things.edit((held = []) => ['new', ...held])
    expect(things.now()).toEqual(ready('new', 'a'))
  })

  it('lets a component show it without asking, and tells it only of what changed', async () => {
    act(() => root.render(createElement(Place)))
    expect(server.asked).toEqual([])
    act(() => void things.ask())
    await server.answer('/things', ['a'])
    expect(shown.map(({ status }) => status)).toEqual(['idle', 'loading', 'ready'])

    act(() => void things.ask())
    await server.answer('/things', ['a'])
    act(() => things.edit((held) => held))
    expect(shown).toHaveLength(3)

    act(() => things.edit(() => ['b']))
    expect(shown.at(-1)).toEqual(ready('b'))
    act(() => clearSession())
    expect(shown.at(-1)).toEqual({ status: 'idle' })
  })
})

import { clearSession, signedIn } from '@pletyvo/api-client/session'
import { tokenFor } from '@pletyvo/api-client/test/session'
import { onlineManager } from '@tanstack/react-query'
import { act, createElement, Fragment } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { askedServer, type AskedServer } from '../test/askedServer'
import { sessionClient } from './client'
import { moment, type Read, useRead } from './useRead'

const lost = new Error('lost')

describe('useRead', () => {
  let server: AskedServer
  let root: Root
  /** What each place on the page has now, by its name. */
  let places: Record<string, Read<string>>
  /** What every render showed. */
  let shown: string[]

  function Place({ name, path }: { name: string; path: string | null }) {
    const read = useRead<string>(path === null ? null : ['one', path], () => server.api(path!))
    places[name] = read
    shown.push(`${name}: ${says(read)}`)
    return null
  }

  const says = ({ loaded }: Read<string>) =>
    loaded.status === 'ready' ? loaded.data : loaded.status === 'failed' ? `failed: ${(loaded.error as Error).message}` : 'loading'
  const now = (name = 'page') => says(places[name])

  /** Puts these places on the page, each with its path; the rest leave. */
  const open = (paths: Record<string, string | null>) =>
    act(() =>
      root.render(
        createElement(Fragment, null, ...Object.entries(paths).map(([name, path]) => createElement(Place, { key: name, name, path }))),
      ),
    )

  beforeEach(() => {
    server = askedServer()
    places = {}
    shown = []
    root = createRoot(document.createElement('div'))
  })

  afterEach(() => {
    act(() => root.unmount())
    onlineManager.setOnline(true)
    clearSession()
  })

  it('asks once for two places that open at once, and changes both', async () => {
    open({ list: '/a', aside: '/a' })
    expect(server.asked).toEqual(['GET /a'])
    await server.answer('/a', 'one')
    expect([now('list'), now('aside')]).toEqual(['one', 'one'])
    act(() => places.list.edit((value) => `${value}!`))
    expect([now('list'), now('aside')]).toEqual(['one!', 'one!'])
  })

  it('shows "loading" in a place that opens, though another holds a copy', async () => {
    open({ first: '/a' })
    await server.answer('/a', 'one')
    open({ first: '/a', second: '/a' })
    expect([now('first'), now('second')]).toEqual(['one', 'loading'])
    await server.answer('/a', 'two')
    expect([now('first'), now('second')]).toEqual(['two', 'two'])
    expect(server.asked).toEqual(['GET /a', 'GET /a'])
  })

  it('reads a path that another place holds when it changes to it', async () => {
    open({ first: '/a', second: '/b' })
    await server.answer('/a', 'a')
    await server.answer('/b', 'b')
    open({ first: '/a', second: '/a' })
    expect([now('first'), now('second')]).toEqual(['a', 'loading'])
    await server.answer('/a', 'a2')
    expect(now('second')).toBe('a2')
    expect(server.asked).toEqual(['GET /a', 'GET /b', 'GET /a'])
  })

  it('shows the failure of its own read, and the other place keeps its copy', async () => {
    open({ first: '/a' })
    await server.answer('/a', 'one')
    open({ first: '/a', second: '/a' })
    await server.fail('/a', lost)
    expect([now('first'), now('second')]).toEqual(['one', 'failed: lost'])
    // What is done to the copy meanwhile doesn't hide the failure.
    act(() => places.first.edit((value) => `${value}!`))
    expect([now('first'), now('second')]).toEqual(['one!', 'failed: lost'])
    act(() => places.second.restart())
    expect([now('first'), now('second')]).toEqual(['one!', 'loading'])
    await server.answer('/a', 'two')
    expect([now('first'), now('second')]).toEqual(['two', 'two'])
  })

  it('has the same edit() while it shows the same reading, for what is remembered with it', async () => {
    open({ page: '/a', aside: '/a' })
    await server.answer('/a', 'one')
    const { edit } = places.page
    act(() => edit((value) => `${value}!`))
    expect(places.page.edit).toBe(edit)
    act(() => places.page.restart())
    // It started over: there is nothing here to change, though the other place still shows it.
    act(() => places.page.edit(() => 'old'))
    expect([now(), now('aside')]).toEqual(['loading', 'one!'])
    await server.answer('/a', 'two')
    act(() => places.page.edit((value) => `${value}!`))
    expect(now()).toBe('two!')
  })

  it('changes nothing from a place that shows no copy yet', async () => {
    open({ first: '/a' })
    await server.answer('/a', 'one')
    open({ first: '/a', second: '/a' })
    act(() => places.second.edit(() => 'mine'))
    expect([now('first'), now('second')]).toEqual(['one', 'loading'])
  })

  it('doesn’t open with a failure from before it opened', async () => {
    open({ first: '/a' })
    await server.answer('/a', 'one')
    act(() => void places.first.refresh())
    await server.fail('/a', lost)
    open({ first: '/a', second: '/a' })
    expect([now('first'), now('second')]).toEqual(['one', 'loading'])
  })

  it('never shows the copy of a page that just closed to the one that opens in its place', async () => {
    open({ group: '/a' })
    await server.answer('/a', 'members only')
    shown = []
    open({ members: '/a' })
    expect(shown.join()).not.toContain('members only')
    await server.fail('/a', new Error('404'))
    expect(now('members')).toBe('failed: 404')
    expect(server.asked).toEqual(['GET /a', 'GET /a'])
  })

  it('shows only the newer answer when it starts over while it loads', async () => {
    open({ page: '/a' })
    act(() => places.page.restart())
    await server.answer('/a', 'before joining')
    expect(now()).toBe('loading')
    await server.answer('/a', 'joined')
    expect(now()).toBe('joined')
    expect(shown.join()).not.toContain('before joining')
    expect(server.asked).toEqual(['GET /a', 'GET /a'])
  })

  it('starts over once however often it is asked to in one go, for the path it is at', async () => {
    open({ page: '/a' })
    await server.answer('/a', 'a')
    const { restart } = places.page
    act(() => {
      restart()
      restart()
      root.render(createElement(Place, { key: 'page', name: 'page', path: '/b' }))
    })
    expect(server.asked.slice(1).every((request) => request === 'GET /b')).toBe(true)
    await server.answer('/b', 'b')
    expect(now()).toBe('b')
    act(() => {
      places.page.restart()
      places.page.restart()
    })
    expect(server.asked.filter((request) => request === 'GET /b')).toHaveLength(2)
  })

  it('gives refresh() the value shown, and nothing to a read that starts', async () => {
    const given: (string | undefined)[] = []
    function Counting() {
      places.page = useRead<string>(['one', '/a'], (value) => {
        given.push(value)
        return server.api('/a')
      })
      return null
    }
    act(() => root.render(createElement(Counting)))
    await server.answer('/a', 'one')
    act(() => places.page.edit(() => 'one!'))
    act(() => void places.page.refresh())
    await server.answer('/a', 'two')
    act(() => places.page.restart())
    expect(given).toEqual([undefined, 'one!', undefined])
  })

  it('shows the newer of two refresh() answers, whichever comes last', async () => {
    open({ page: '/a' })
    await server.answer('/a', 'one')
    let settled = 0
    act(() => void places.page.refresh().then(() => (settled += 1)))
    act(() => void places.page.refresh().then(() => (settled += 1)))
    await server.answer('/a', 'older')
    expect(now()).toBe('one')
    await server.answer('/a', 'newer')
    expect(now()).toBe('newer')
    expect(settled).toBe(2)
  })

  it('says nothing about an older question that fails after it started over', async () => {
    open({ page: '/a' })
    await server.answer('/a', 'one')
    act(() => void places.page.refresh())
    act(() => places.page.restart())
    await server.fail('/a', lost)
    expect(now()).toBe('loading')
    await server.answer('/a', 'two')
    expect(now()).toBe('two')
    expect(shown.join()).not.toContain('failed')
  })

  it('refreshes also after the device’s clock was set back', async () => {
    open({ page: '/a' })
    await server.answer('/a', 'one')
    vi.useFakeTimers({ now: Date.now() - 3_600_000, toFake: ['Date'] })
    try {
      act(() => void places.page.refresh())
      expect(server.asked).toEqual(['GET /a', 'GET /a'])
      await server.answer('/a', 'two')
      expect(now()).toBe('two')
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a change made while a refresh() that then fails is under way', async () => {
    open({ page: '/a' })
    await server.answer('/a', 'one')
    act(() => void places.page.refresh())
    act(() => places.page.edit((value) => `${value}, liked`))
    await server.fail('/a', lost)
    expect(now()).toBe('one, liked')
  })

  describe('refreshOrThrow()', () => {
    /** Asks for it, and what came of that: nothing while the server hasn't answered. */
    function asked() {
      const outcome: { is?: unknown } = {}
      act(() => void places.page.refreshOrThrow().then(() => (outcome.is = 'read'), (error: unknown) => (outcome.is = error)))
      return outcome
    }

    it('says why when it fails, while the copy stays', async () => {
      open({ page: '/a' })
      await server.answer('/a', 'one')
      const first = asked()
      await server.fail('/a', lost)
      expect(first.is).toBe(lost)
      expect(now()).toBe('one')
      const second = asked()
      await server.answer('/a', 'two')
      expect(second.is).toBe('read')
      expect(now()).toBe('two')
    })

    it('starts over where nothing could be read: the page itself says how that goes', async () => {
      open({ page: '/a' })
      await server.fail('/a', lost)
      const outcome = asked()
      expect(now()).toBe('loading')
      await server.fail('/a', lost)
      expect(outcome.is).toBe('read')
      expect(now()).toBe('failed: lost')
      expect(server.asked).toEqual(['GET /a', 'GET /a'])
    })

    it('asks for nothing more while it loads', async () => {
      open({ page: '/a' })
      const outcome = asked()
      await server.answer('/a', 'one')
      expect(outcome.is).toBe('read')
      expect(server.asked).toEqual(['GET /a'])
    })

    it('says nothing about a question that a newer one took the place of', async () => {
      open({ page: '/a' })
      await server.answer('/a', 'one')
      const older = asked()
      act(() => void places.page.refresh())
      await server.fail('/a', lost)
      await server.answer('/a', 'two')
      expect(older.is).toBe('read')
      expect(now()).toBe('two')
    })
  })

  it('drops the answer to a question of the last sign-in', async () => {
    signedIn({ accessToken: tokenFor('olena'), expiresIn: 900 })
    open({ page: '/a' })
    const hers = sessionClient()
    clearSession('signedOut')
    open({})
    signedIn({ accessToken: tokenFor('taras'), expiresIn: 900 })
    open({ page: '/a' })
    await server.answer('/a', 'Olena’s')
    expect(now()).toBe('loading')
    await server.answer('/a', 'Taras’s')
    expect(now()).toBe('Taras’s')
    expect(shown.join()).not.toContain('Olena’s')
    expect(hers.getQueryCache().getAll()).toEqual([])
  })

  it('reads anew for whoever signs in next, in a page that stayed open', async () => {
    signedIn({ accessToken: tokenFor('olena'), expiresIn: 900 })
    open({ page: '/a' })
    await server.answer('/a', 'Olena’s')
    shown = []
    clearSession('signedOut')
    signedIn({ accessToken: tokenFor('taras'), expiresIn: 900 })
    open({ page: '/a' })
    expect(now()).toBe('loading')
    await server.answer('/a', 'Taras’s')
    act(() => places.page.edit((value) => `${value}!`))
    expect(now()).toBe('Taras’s!')
    expect(shown.join()).not.toContain('Olena’s')
    expect(server.asked).toEqual(['GET /a', 'GET /a'])
  })

  it('doesn’t open with the failure of a page that just closed', async () => {
    open({ group: '/a' })
    await server.fail('/a', lost)
    shown = []
    open({ members: '/a' })
    expect(shown.join()).not.toContain('failed')
    await server.answer('/a', 'one')
    expect(now('members')).toBe('one')
  })

  it('fails at once while offline, and keeps what it shows', async () => {
    open({ page: '/a' })
    await server.answer('/a', 'one')
    onlineManager.setOnline(false)
    act(() => void places.page.refresh())
    await server.fail('/a', lost)
    expect(now()).toBe('one')
    open({ other: '/b' })
    expect(server.asked).toEqual(['GET /a', 'GET /a', 'GET /b'])
    await server.fail('/b', lost)
    expect(now('other')).toBe('failed: lost')
    await act(async () => onlineManager.setOnline(true))
    expect(server.asked).toHaveLength(3)
  })

  it('gives the same `loaded` until it says something else, for the effects that depend on it', async () => {
    open({ page: '/a' })
    const { loaded: loading } = places.page
    open({ page: '/a', aside: '/b' })
    expect(places.page.loaded).toBe(loading)
    await server.answer('/a', 'one')
    const { loaded } = places.page
    act(() => void places.page.refresh())
    await server.fail('/a', lost)
    open({ page: '/a' })
    expect(places.page.loaded).toBe(loaded)
    act(() => void places.page.refresh())
    await server.answer('/a', 'one')
    expect(places.page.loaded).toEqual({ status: 'ready', data: 'one' })
  })

  it('gives a new object for every answer, for the effects that depend on it', async () => {
    let read!: Read<{ name: string }>
    function Page() {
      read = useRead<{ name: string }>(['one', '/a'], () => server.api('/a'))
      return null
    }
    act(() => root.render(createElement(Page)))
    await server.answer('/a', { name: 'a' })
    const { loaded } = read
    act(() => void read.refresh())
    await server.answer('/a', { name: 'a' })
    expect(read.loaded).toEqual(loaded)
    expect(read.loaded.status === 'ready' && loaded.status === 'ready' && read.loaded.data !== loaded.data).toBe(true)
  })

  it('reads nothing without a key', async () => {
    open({ page: null })
    expect(now()).toBe('loading')
    expect(server.asked).toEqual([])
  })

  it('takes changes to what it shows on the way back, and keeps it when that read fails', async () => {
    open({ page: '/a' })
    await server.answer('/a', 'one')
    open({ page: '/b' })
    open({ page: '/a' })
    act(() => places.page.edit((value) => `${value}!`))
    await server.fail('/a', lost)
    expect(now()).toBe('one!')
  })

  it('holds what it showed only until something else shows', async () => {
    const held = () => sessionClient().getQueryCache().getAll().map((query) => query.queryKey.at(-1))
    open({ page: '/a' })
    await server.answer('/a', 'a')
    open({ page: '/b' })
    await act(() => new Promise((resolve) => setTimeout(resolve, 5)))
    expect(held()).toEqual(['/a', '/b'])
    await server.answer('/b', 'b')
    await act(() => new Promise((resolve) => setTimeout(resolve, 5)))
    expect(held()).toEqual(['/b'])
  })

  it('doesn’t go back to what it showed before it started over', async () => {
    open({ page: '/a' })
    await server.answer('/a', 'one')
    act(() => places.page.restart())
    open({ page: '/b' })
    open({ page: '/a' })
    expect(now()).toBe('loading')

    await server.answer('/a', 'one')
    act(() => places.page.restart())
    await server.answer('/a', 'two')
    open({ page: '/b' })
    open({ page: '/a' })
    expect(now()).toBe('two')
  })

  it('doesn’t go back to what the last sign-in showed', async () => {
    signedIn({ accessToken: tokenFor('olena'), expiresIn: 900 })
    open({ page: '/a' })
    await server.answer('/a', 'mine')
    open({ page: '/b' })
    signedIn({ accessToken: tokenFor('taras'), expiresIn: 900 })
    shown = []
    open({ page: '/a' })
    expect(shown.join()).not.toContain('mine')
  })

  describe('saved()', () => {
    it('asks for nothing when every read answered before the change began', async () => {
      open({ page: '/a' })
      await server.answer('/a', 'one')
      const began = moment()
      act(() => places.page.saved(began))
      expect(server.asked).toEqual(['GET /a'])
    })

    it('reads again when a read was under way, and drops that one’s answer', async () => {
      open({ page: '/a' })
      await server.answer('/a', 'one')
      const began = moment()
      act(() => void places.page.refresh())
      act(() => {
        places.page.edit((value) => `${value}, changed`)
        places.page.saved(began)
      })
      expect(server.asked).toHaveLength(3)
      await server.answer('/a', 'one')
      expect(now()).toBe('one, changed')
      await server.answer('/a', 'changed')
      expect(now()).toBe('changed')
    })

    it('reads again when a read answered since the change began', async () => {
      open({ page: '/a' })
      await server.answer('/a', 'one')
      const began = moment()
      act(() => void places.page.refresh())
      await server.answer('/a', 'one')
      act(() => places.page.saved(began))
      expect(server.asked).toHaveLength(3)
    })

    it('reads again when it was still loading, and shows only that answer', async () => {
      open({ page: '/a' })
      const began = moment()
      act(() => places.page.saved(began))
      expect(server.asked).toHaveLength(2)
      await server.answer('/a', 'older')
      expect(now()).toBe('loading')
      await server.answer('/a', 'newer')
      expect(now()).toBe('newer')
    })
  })

  it('leaves nothing behind once every place is closed', async () => {
    open({ page: '/a', other: '/b' })
    await server.answer('/a', 'one')
    open({})
    await act(async () => new Promise((resolve) => setTimeout(resolve, 5)))
    expect(sessionClient().getQueryCache().getAll()).toEqual([])
  })
})

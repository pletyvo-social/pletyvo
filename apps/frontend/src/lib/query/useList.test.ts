import { act, createElement, Fragment } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { askedServer, type AskedServer } from '../../test/askedServer'
import { type List, useList } from './useList'

type Item = { id: string; liked?: boolean }

const page = (ids: string, nextCursor: string | null = null) => ({ items: [...ids].map((id) => ({ id })), nextCursor })

describe('useList', () => {
  let server: AskedServer
  let root: Root
  let places: Record<string, List<Item>>

  function Place({ name }: { name: string }) {
    places[name] = useList<Item>(['letters'], {
      first: (shown) => server.api(`/letters?shown=${shown}`),
      next: (cursor) => server.api(`/letters?after=${cursor}`),
      idOf: (item) => item.id,
    })
    return null
  }

  const open = (...names: string[]) =>
    act(() => root.render(createElement(Fragment, null, ...names.map((name) => createElement(Place, { key: name, name })))))
  const list = (name = 'page') => {
    const { loaded } = places[name]
    if (loaded.status !== 'ready') throw new Error(`The list is ${loaded.status}`)
    return loaded.data
  }
  const shown = (name?: string) => list(name).items.map((item) => item.id).join('')
  const without = (...ids: string[]) => (items: Item[]) => items.filter((item) => !ids.includes(item.id))

  beforeEach(() => {
    server = askedServer()
    places = {}
    root = createRoot(document.createElement('div'))
  })

  afterEach(() => act(() => root.unmount()))

  it('adds the next page to the list as it is when the page comes', async () => {
    open('page')
    await server.answer('/letters?shown=0', page('ab', 'b'))
    expect(list()).toMatchObject({ cursor: 'b', more: 'idle' })
    act(() => places.page.loadMore())
    expect(list().more).toBe('loading')
    act(() => places.page.edit((items) => [{ id: 'n' }, ...items.map((item) => ({ ...item, liked: item.id === 'b' }))]))
    act(() => places.page.edit(without('a')))
    await server.answer('/letters?after=b', page('bcd', 'd'))
    // What is there already stays as it was changed.
    expect(list().items).toEqual([{ id: 'n' }, { id: 'b', liked: true }, { id: 'c' }, { id: 'd' }])
    expect(list()).toMatchObject({ cursor: 'd', more: 'idle' })
  })

  it('doesn’t bring back what was taken out while a page was on its way', async () => {
    open('page')
    await server.answer('/letters?shown=0', page('ab', 'b'))
    act(() => places.page.loadMore())
    act(() => places.page.edit(without('b')))
    act(() => places.page.edit(without('a')))
    // Read before they were taken out, and after they moved to the next page.
    await server.answer('/letters?after=b', page('abc'))
    expect(shown()).toBe('c')
    // Put back here, it stays.
    act(() => places.page.edit((items) => [{ id: 'b' }, ...items]))
    await act(async () => places.page.merge(Promise.resolve(page('b')), (now, { items }) => ({ ...now, items })))
    expect(shown()).toBe('b')
  })

  it('asks for one page however often it is asked in one go, and for none after the last', async () => {
    open('page')
    act(() => places.page.loadMore())
    await server.answer('/letters?shown=0', page('ab', 'b'))
    act(() => {
      places.page.loadMore()
      places.page.loadMore()
    })
    await server.answer('/letters?after=b', page('c'))
    expect(list().more).toBe('done')
    act(() => places.page.loadMore())
    expect(server.asked).toEqual(['GET /letters?shown=0', 'GET /letters?after=b'])
  })

  it('says why the next page failed until it is asked for again', async () => {
    const lost = new Error('lost')
    open('page')
    await server.answer('/letters?shown=0', page('ab', 'b'))
    act(() => places.page.loadMore())
    await server.fail('/letters?after=b', lost)
    expect(list()).toMatchObject({ more: 'failed', moreError: lost, cursor: 'b' })
    expect(shown()).toBe('ab')
    act(() => places.page.loadMore())
    expect(list()).toMatchObject({ more: 'loading', moreError: undefined })
    await server.answer('/letters?after=b', page('c'))
    expect(shown()).toBe('abc')
  })

  it('drops a page asked for before the list started over', async () => {
    open('page')
    await server.answer('/letters?shown=0', page('ab', 'b'))
    act(() => places.page.loadMore())
    act(() => places.page.restart())
    await server.answer('/letters?shown=0', page('ab', 'b'))
    await server.answer('/letters?after=b', page('c'))
    expect(shown()).toBe('ab')
    expect(list().more).toBe('idle')
  })

  it('reads as many as are shown on refresh(), and still adds a page asked for before it', async () => {
    open('page')
    await server.answer('/letters?shown=0', page('ab', 'b'))
    act(() => places.page.loadMore())
    await server.answer('/letters?after=b', page('cd', 'd'))
    act(() => places.page.loadMore())
    act(() => void places.page.refresh())
    await server.answer('/letters?shown=4', page('nabc', 'c'))
    expect(shown()).toBe('nabc')
    await server.answer('/letters?after=d', page('ef'))
    expect(shown()).toBe('nabcef')
    expect(list().more).toBe('done')
  })

  it('gives each place that shows the list its own pages', async () => {
    open('one')
    await server.answer('/letters?shown=0', page('ab', 'b'))
    act(() => places.one.loadMore())
    await server.answer('/letters?after=b', page('cd'))
    open('one', 'two')
    await server.answer('/letters?shown=0', page('ab', 'b'))
    expect([shown('one'), shown('two')]).toEqual(['abcd', 'ab'])
  })
})
